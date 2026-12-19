import {
  type PrismaClient,
  type User,
  type BudgetStatus,
  type Category,
  type Budget,
  TransactionType,
  type CategoryType,
  type Transaction,
  type Card,
  CardType,
  PeriodType,
  BudgetKind,
  Prisma,
  StrategyType,
} from "@prisma/client";
import { HttpError } from "../errors";
import { formatBudget, formatBudgetCategories } from "../db/converter";
import { getAccountEntitlements } from "./entitlements";
import { isBudgetLocked } from "../utils/entitlements";
import type { PrismaClientTx } from "../prisma";
import type { z } from "zod";
import type {
  createBudgetSchema,
  createBudgetWithCardsSchema,
} from "../api-schemas/budgets";
import { accountTemplates } from "./categories";
import { splitsInclude } from "./transactions";
import { createCard as createCardService, resolveDefaultCard } from "./cards";
import {
  calculateCardFinancials,
  withoutCardPayments,
} from "./card-financials";
import type {
  UpdateBudgetData,
  BudgetCategories,
  UpdateBudgetCategoryData,
} from "../types/budget";
import type { TransactionSplitWithCategory } from "../types/transaction";
import {
  cardTransactionsInWindow,
  computeCarry,
  computeQuickFill,
  effectivePlanned,
  getMonthWindow,
  monthPresence,
  monthsKeptHidden,
  parseMonthKey,
  plannedForMonth,
  plannedTotalForMonth,
  projectCategoryToMonth,
  QUICK_FILL_SOURCES,
  quickFillRefusal,
  resolveMonthWindow,
  toMonthKey,
  type MonthKey,
  type MonthVisibility,
  type CategoryVisibilityChange,
  type QuickFillCategory,
  type QuickFillPreview,
  type QuickFillSource,
} from "../utils/budget-month";
import {
  calculateCategoryAvailable,
  getCategoryStatus,
  isWithinWindow,
  type DateWindow,
} from "../utils/spending";
import { notScheduledWhere, toStoredDate } from "../utils/scheduled";

/**
 * Budget-level transactions: drops split purchases, which are category spending.
 * Split income stays; its splits only tag categories it funds.
 */
export const notSplitSpendingWhere = {
  OR: [{ splits: { none: {} } }, { transactionType: TransactionType.INCOME }],
} satisfies Prisma.TransactionWhereInput;

const resolveBudgetMonthWindow = async (
  tx: PrismaClientTx,
  budgetId: string,
  monthParam: string | null | undefined,
): Promise<DateWindow | null> => {
  if (!monthParam) return null;
  const budget = await tx.budget.findFirstOrThrow({
    where: { id: budgetId },
    select: { kind: true },
  });
  return resolveMonthWindow(budget.kind, monthParam);
};

/**
 * The month view of each category present in the month starting `window.start`:
 * projected to the month, with its carry and `visibility` (`hidden` ones plan nothing
 * and have no transactions that month, so callers listing the month leave them out).
 */
const scopeCategoriesToMonth = async <
  C extends Omit<QuickFillCategory, "months"> & {
    rollover: boolean;
    hiddenFrom: Date | null;
  },
>(
  tx: PrismaClientTx,
  budgetId: string,
  categories: C[],
  window: DateWindow,
) => {
  const rows = await tx.categoryMonth.findMany({
    where: { month: { lte: window.start }, category: { budgetId } },
    select: { categoryId: true, month: true, assigned: true, hidden: true },
  });
  const rowsByCategory = new Map<string, typeof rows>();
  for (const row of rows) {
    rowsByCategory.set(row.categoryId, [
      ...(rowsByCategory.get(row.categoryId) ?? []),
      row,
    ]);
  }
  const month = toMonthKey(window.start);
  return categories.flatMap((category) => {
    const planned = {
      ...category,
      months: rowsByCategory.get(category.id) ?? [],
    };
    const presence = monthPresence(planned, month);
    if (presence === "absent") return [];
    return [
      {
        ...projectCategoryToMonth(
          category,
          window,
          effectivePlanned(planned, month),
        ),
        carry: computeCarry(planned, month),
        visibility: presence as MonthVisibility,
      },
    ];
  });
};

/** Reuses the budget's debit card, or creates one named "Main" linked to its general card. */
export async function ensureMainDebitCard(
  tx: PrismaClientTx,
  budgetId: string,
  userId: string,
): Promise<Card> {
  const existing = await tx.card.findFirst({
    where: {
      budgetId,
      cardType: {
        in: [CardType.DEBIT, CardType.BUSINESS_DEBIT],
      },
      deleted: null,
    },
  });
  if (existing) return existing;

  const defaultCard = await resolveDefaultCard(tx, {
    name: "Main",
    lastFourDigits: null,
    cardType: CardType.DEBIT,
    spendingLimit: null,
    userId,
  });

  return tx.card.create({
    data: {
      name: defaultCard.name,
      cardType: CardType.DEBIT,
      userId,
      budgetId,
      amountSpent: 0,
      defaultCardId: defaultCard.id,
    },
  });
}

export const newContinuousBudgetData = (accountId: string) => ({
  name: "Monthly budget",
  kind: BudgetKind.CONTINUOUS,
  period: PeriodType.MONTHLY,
  strategy: StrategyType.ZERO_SUM,
  startAt: getMonthWindow(toMonthKey(new Date())).start,
  endAt: null,
  accountId,
});

/** The account's continuous budget, created on first use with a "Main" debit card for income. */
export async function getOrCreateContinuousBudget(
  prisma: PrismaClient,
  user: User & { accountId: string },
): Promise<Budget> {
  return prisma.$transaction(
    async (tx) => {
      const existing = await tx.budget.findFirst({
        where: {
          accountId: user.accountId,
          kind: BudgetKind.CONTINUOUS,
          deleted: null,
        },
      });
      if (existing) return existing;

      const budget = await tx.budget.create({
        data: newContinuousBudgetData(user.accountId),
      });
      await ensureMainDebitCard(tx, budget.id, user.id);
      return budget;
    },
    // Serializable so two concurrent first visits can't both create one.
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function getBudgetById(
  tx: PrismaClient,
  id: string,
  params: URLSearchParams,
) {
  const excludeCardPayments = params.get("excludeCardPayments") === "true";

  const budget = await tx.budget.findFirst({
    where: {
      id,
      deleted: null,
    },
    include: {
      categories: {
        where: {
          deleted: null,
        },
        include: {
          transactions: {
            where: {
              deleted: null,
              ...(excludeCardPayments && {
                transactionType: {
                  not: TransactionType.CARD_PAYMENT,
                },
              }),
            },
            orderBy: [
              { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
              { createdAt: "desc" as const },
            ],
          },
          // Split parents carry categoryId = null, so their share of the
          // spend lives here instead of in `transactions` above. See
          // lib/utils/spending.ts (SpendingSplit / getSplitSpending).
          transactionSplits: {
            where: {
              transaction: { deleted: null },
            },
            include: {
              transaction: true,
            },
          },
        },
      },
      transactions: {
        where: {
          deleted: null,
          categoryId: null, // Only transactions without categories (card payments/income)
          ...notSplitSpendingWhere,
          ...(excludeCardPayments && {
            transactionType: {
              not: TransactionType.CARD_PAYMENT,
            },
          }),
        },
        include: {
          card: true,
          // Income's category tags, so its rows can say what they fund.
          ...splitsInclude,
        },
        orderBy: [
          { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
          { createdAt: "desc" as const },
        ],
      },
      cards: {
        where: {
          deleted: null,
        },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      },
    },
  });

  if (!budget) {
    throw new HttpError("Budget not found", 404);
  }

  const monthWindow = resolveMonthWindow(budget.kind, params.get("month"));
  const scoped = monthWindow
    ? {
        ...budget,
        categories: (
          await scopeCategoriesToMonth(
            tx,
            budget.id,
            budget.categories,
            monthWindow,
          )
        ).filter((category) => category.visibility !== "hidden"),
        transactions: budget.transactions.filter((transaction) =>
          isWithinWindow(transaction, monthWindow),
        ),
      }
    : budget;

  // Compute the downgrade lock flag against the account's active budgets.
  const account = await getAccountEntitlements(tx, budget.accountId);
  const activeBudgets = await tx.budget.findMany({
    where: { accountId: budget.accountId, deleted: null, status: "ACTIVE" },
    select: { id: true, createdAt: true, kind: true },
  });

  return {
    ...formatBudget(scoped),
    locked: isBudgetLocked(account, budget, activeBudgets),
  };
}

export async function createBudget(
  tx: PrismaClientTx,
  data: z.infer<typeof createBudgetSchema>,
  user: User & { accountId: string },
) {
  // Create the budget
  const budget = await tx.budget.create({
    data: {
      name: data.name,
      strategy: data.strategy,
      period: PeriodType.ONE_TIME,
      startAt: new Date(data.startAt),
      endAt: new Date(data.endAt),
      accountId: user.accountId,
    },
  });

  const shouldCreateDefaultDebitCard =
    data.shouldCreateDefaultDebitCard ?? true;

  // Used to attach "income" transactions to a card at budget-creation time.
  // If we're skipping default debit-card creation, these transactions may be created with no cardId.
  let mainDebitCard: Card | null = null;

  if (shouldCreateDefaultDebitCard) {
    mainDebitCard = await ensureMainDebitCard(tx, budget.id, user.id);
  }

  // Create income transactions only when we can link them to a debit card.
  // When `shouldCreateDefaultDebitCard` is false, the client creates cards first
  // and then creates INCOME transactions once the debit card id is available.
  if (mainDebitCard?.id && data.incomes && data.incomes.length > 0) {
    for (const income of data.incomes) {
      await tx.transaction.create({
        data: {
          name: income.source,
          description: income.description,
          amount: income.amount, // Positive amount for income
          budgetId: budget.id,
          cardId: mainDebitCard.id,
          accountId: user.accountId,
          userId: user.id,
          transactionType: TransactionType.INCOME,
          categoryId: null, // Income transactions don't have categories
          occurredAt: toStoredDate(data.localDate),
        },
      });
    }
  }

  // Create budget category allocations
  if (data.categoryAllocations && data.categoryAllocations.length > 0) {
    // Fetch all default categories to match against
    const defaultCategories = await tx.category.findMany({
      where: accountTemplates(user.accountId),
    });

    // Create a map of (name, group) -> defaultCategoryId for quick lookup
    const defaultCategoryMap = new Map<string, string>();
    defaultCategories.forEach((cat) => {
      const key = `${cat.name}|${cat.group}`;
      defaultCategoryMap.set(key, cat.id);
    });

    // Create categories with proper defaultCategoryId linking
    for (const { name, group, allocatedAmount } of data.categoryAllocations) {
      const key = `${name}|${group}`;
      const defaultCategoryId = defaultCategoryMap.get(key) ?? null;

      await tx.category.create({
        data: {
          budgetId: budget.id,
          name,
          group,
          allocatedAmount,
          defaultCategoryId,
        },
      });
    }
  }

  return budget;
}

async function createBudgetWithCardsAndIncomes(
  tx: PrismaClientTx,
  data: z.infer<typeof createBudgetWithCardsSchema>,
  user: User & { accountId: string },
) {
  const budget = await tx.budget.create({
    data: {
      name: data.name,
      strategy: data.strategy,
      period: PeriodType.ONE_TIME,
      startAt: new Date(data.startAt),
      endAt: new Date(data.endAt),
      accountId: user.accountId,
    },
  });

  const failedCards: string[] = [];
  const createdCards: Card[] = [];

  // Create cards first (best effort). If any card fails, we skip income creation.
  const cardsToInclude = data.cardsToInclude ?? [];
  for (const card of cardsToInclude) {
    try {
      const createdCard = await createCardService(
        tx,
        { ...card, budgetId: budget.id },
        user,
      );
      createdCards.push(createdCard);
    } catch {
      failedCards.push(card.name);
    }
  }

  // Ensure we have a debit card to attach incomes to.
  const debitCards = createdCards.filter(
    (c) =>
      c.cardType === CardType.DEBIT || c.cardType === CardType.BUSINESS_DEBIT,
  );
  let debitCardToUse =
    debitCards.find((c) => c.name === "Main") ?? debitCards[0] ?? null;

  if (!debitCardToUse) {
    try {
      const defaultDebitCard = await createCardService(
        tx,
        {
          name: "Main",
          cardType: CardType.DEBIT,
          userId: user.id,
          budgetId: budget.id,
        },
        user,
      );
      createdCards.push(defaultDebitCard);
      debitCardToUse = defaultDebitCard;
    } catch {
      failedCards.push("Main");
      debitCardToUse = null;
    }
  }

  // Create budget category allocations
  if (data.categoryAllocations && data.categoryAllocations.length > 0) {
    // Fetch all default categories to match against (same behavior as `createBudget`)
    const defaultCategories = await tx.category.findMany({
      where: accountTemplates(user.accountId),
    });

    const defaultCategoryMap = new Map<string, string>();
    defaultCategories.forEach((cat) => {
      const key = `${cat.name}|${cat.group}`;
      defaultCategoryMap.set(key, cat.id);
    });

    for (const { name, group, allocatedAmount } of data.categoryAllocations) {
      const key = `${name}|${group}`;
      const defaultCategoryId = defaultCategoryMap.get(key) ?? null;

      await tx.category.create({
        data: {
          budgetId: budget.id,
          name,
          group,
          allocatedAmount,
          defaultCategoryId,
        },
      });
    }
  }

  const failedIncomes: string[] = [];

  // Requirement: if any card creation/copy fails, incomes should not be created.
  const incomesToCreate = data.incomes ?? [];
  const debitCardId = debitCardToUse?.id;
  const shouldCreateIncomes =
    failedCards.length === 0 && debitCardId && incomesToCreate.length > 0;

  if (shouldCreateIncomes) {
    for (const income of incomesToCreate) {
      try {
        await tx.transaction.create({
          data: {
            name: income.source,
            description: income.description,
            amount: income.amount, // Positive amount for income
            budgetId: budget.id,
            cardId: debitCardId,
            accountId: user.accountId,
            userId: user.id,
            transactionType: TransactionType.INCOME,
            categoryId: null, // Income transactions don't have categories
            occurredAt: toStoredDate(data.localDate),
          },
        });
      } catch {
        failedIncomes.push(income.source);
      }
    }
  }

  return {
    message: "Budget created successfully",
    budget,
    failedCards,
    failedIncomes,
    incomesSkipped: failedCards.length > 0,
  };
}

export async function createBudgetFromScratchWithCards(
  tx: PrismaClientTx,
  data: z.infer<typeof createBudgetWithCardsSchema>,
  user: User & { accountId: string },
) {
  return createBudgetWithCardsAndIncomes(tx, data, user);
}

// The monthly budget is permanent: only its name and strategy can change.
async function assertNotContinuous(
  tx: PrismaClientTx,
  id: string,
  accountId: string,
) {
  const budget = await tx.budget.findFirst({
    where: { id, accountId, deleted: null },
    select: { kind: true },
  });
  if (budget?.kind === BudgetKind.CONTINUOUS) {
    throw new HttpError("This isn't available for the monthly budget", 400);
  }
}

export async function updateBudget(
  tx: PrismaClientTx,
  id: string,
  data: UpdateBudgetData,
  user: User & { accountId: string },
) {
  if (data.startAt || data.endAt || data.categoryAllocations) {
    await assertNotContinuous(tx, id, user.accountId);
  }

  // Update the budget
  const budget = await tx.budget.update({
    where: {
      id,
      accountId: user.accountId,
      deleted: null,
    },
    data: {
      name: data.name,
      strategy: data.strategy,
      startAt: data.startAt ? new Date(data.startAt) : undefined,
      endAt: data.endAt ? new Date(data.endAt) : undefined,
    },
  });
  // Checked after the write so a one-sided date change is compared with the stored other side; the caller's transaction rolls it back.
  if (budget.startAt && budget.endAt && budget.endAt < budget.startAt) {
    throw new HttpError("End date must be on or after the start date", 400);
  }

  // Update budget category allocations if provided
  if (data.categoryAllocations) {
    // Delete existing allocations
    await tx.category.updateMany({
      where: {
        budgetId: id,
        deleted: null,
      },
      data: {
        deleted: new Date(),
      },
    });

    // Create new allocations
    if (data.categoryAllocations.length > 0) {
      // Fetch all default categories to match against
      const defaultCategories = await tx.category.findMany({
        where: accountTemplates(user.accountId),
      });

      // Create a map of (name, group) -> defaultCategoryId for quick lookup
      const defaultCategoryMap = new Map<string, string>();
      defaultCategories.forEach((cat) => {
        const key = `${cat.name}|${cat.group}`;
        defaultCategoryMap.set(key, cat.id);
      });

      // Create categories with proper defaultCategoryId linking
      for (const { name, group, allocatedAmount } of data.categoryAllocations) {
        const key = `${name}|${group}`;
        const defaultCategoryId = defaultCategoryMap.get(key) ?? null;

        await tx.category.create({
          data: {
            budgetId: id,
            name,
            group,
            allocatedAmount,
            defaultCategoryId,
          },
        });
      }
    }
  }

  return budget;
}

export async function deleteBudget(
  tx: PrismaClientTx,
  id: string,
  user: User & { accountId: string },
) {
  await assertNotContinuous(tx, id, user.accountId);

  // Soft delete the budget
  await tx.budget.update({
    where: {
      id,
      accountId: user.accountId,
      deleted: null,
    },
    data: {
      deleted: new Date(),
    },
  });

  // Soft delete budget categories
  await tx.category.updateMany({
    where: {
      budgetId: id,
      deleted: null,
    },
    data: {
      deleted: new Date(),
    },
  });

  return { success: true };
}

export async function getBudgets(
  tx: PrismaClient,
  accountId: string,
  status?: BudgetStatus,
  excludeCardPayments?: boolean,
): Promise<(Budget & { locked: boolean })[]> {
  const whereClause = {
    accountId,
    deleted: null,
    ...(status && { status }),
  };

  // Sort completed and archived budgets by created date (descending - newest first)
  // Active budgets are also sorted by createdAt descending (newest first)
  const orderBy =
    status === "COMPLETED" || status === "ARCHIVED"
      ? { createdAt: "desc" as const }
      : { createdAt: "desc" as const };

  const budgets = await tx.budget.findMany({
    where: whereClause,
    include: {
      categories: {
        where: { deleted: null },
        include: {
          transactions: {
            where: {
              deleted: null,
              ...(excludeCardPayments && {
                transactionType: {
                  not: "CARD_PAYMENT",
                },
              }),
            },
          },
          // See getBudgetById above — split parents' spend lives here.
          transactionSplits: {
            where: {
              transaction: { deleted: null },
            },
            include: {
              transaction: true,
            },
          },
        },
      },
      transactions: {
        where: {
          deleted: null,
          categoryId: null,
          ...notSplitSpendingWhere,
          ...(excludeCardPayments && {
            transactionType: {
              not: "CARD_PAYMENT",
            },
          }),
        },
        include: {
          card: true,
        },
        orderBy: [
          { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
          { createdAt: "desc" as const },
        ],
      },
      cards: {
        where: {
          deleted: null,
        },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              firstName: true,
              lastName: true,
            },
          },
        },
      },
    },
    orderBy,
  });

  // Compute the downgrade lock flag once per request. The lock rule needs the
  // full set of ACTIVE budgets (not just the filtered `status` slice), so load
  // them separately unless the current query already returned exactly that.
  const account = await getAccountEntitlements(tx, accountId);
  const activeBudgets =
    status === "ACTIVE"
      ? budgets.map((b) => ({ id: b.id, createdAt: b.createdAt, kind: b.kind }))
      : await tx.budget.findMany({
          where: { accountId, deleted: null, status: "ACTIVE" },
          select: { id: true, createdAt: true, kind: true },
        });

  return budgets.map((budget) => ({
    ...budget,
    locked: isBudgetLocked(account, budget, activeBudgets),
  }));
}

export async function markBudgetCompleted(
  tx: PrismaClientTx,
  budgetId: string,
  user: User & { accountId: string },
) {
  await assertNotContinuous(tx, budgetId, user.accountId);

  return await tx.budget.update({
    where: {
      id: budgetId,
      accountId: user.accountId,
      deleted: null,
    },
    data: {
      status: "COMPLETED" as BudgetStatus,
    },
  });
}

export async function markBudgetArchived(
  tx: PrismaClientTx,
  budgetId: string,
  user: User & { accountId: string },
) {
  await assertNotContinuous(tx, budgetId, user.accountId);

  return await tx.budget.update({
    where: {
      id: budgetId,
      accountId: user.accountId,
      deleted: null,
    },
    data: {
      status: "ARCHIVED" as BudgetStatus,
    },
  });
}

export async function reactivateBudget(
  tx: PrismaClientTx,
  budgetId: string,
  user: User & { accountId: string },
) {
  await assertNotContinuous(tx, budgetId, user.accountId);

  return await tx.budget.update({
    where: {
      id: budgetId,
      accountId: user.accountId,
      deleted: null,
    },
    data: {
      status: "ACTIVE" as BudgetStatus,
    },
  });
}

// Budget Categories

export const getBudgetCategories = async (
  tx: PrismaClientTx,
  budgetId: string,
  searchQuery?: string,
  month?: string | null,
  scheduledBefore: Date | null = null,
): Promise<BudgetCategories> => {
  const monthWindow = await resolveBudgetMonthWindow(tx, budgetId, month);
  const categories = await tx.category.findMany({
    where: {
      budgetId: budgetId,
      deleted: null,
      ...(searchQuery?.trim() && {
        OR: [
          // Search in category name
          {
            name: {
              contains: searchQuery.trim(),
              mode: "insensitive",
            },
          },
          // Search in allocated amount (exact match for numbers)
          ...(isNaN(Number(searchQuery))
            ? []
            : [
                {
                  allocatedAmount: Number(searchQuery),
                },
              ]),
          // Search in transactions
          {
            transactions: {
              some: {
                deleted: null,
                OR: [
                  // Search in transaction name
                  {
                    name: {
                      contains: searchQuery.trim(),
                      mode: "insensitive",
                    },
                  },
                  // Search in transaction description
                  {
                    description: {
                      contains: searchQuery.trim(),
                      mode: "insensitive",
                    },
                  },
                  // Search in transaction amount (exact match for numbers)
                  ...(isNaN(Number(searchQuery))
                    ? []
                    : [
                        {
                          amount: Number(searchQuery),
                        },
                      ]),
                ],
              },
            },
          },
        ],
      }),
    },
    include: {
      transactions: {
        where: {
          deleted: null,
          ...notScheduledWhere(scheduledBefore),
        },
        select: {
          id: true,
          name: true,
          description: true,
          amount: true,
          transactionType: true,
          createdAt: true,
          occurredAt: true,
        },
        orderBy: [
          { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
          { createdAt: "desc" as const },
        ],
      },
      // Split parents' share of this category's spend (see getBudgetById).
      transactionSplits: {
        where: {
          transaction: {
            deleted: null,
            ...notScheduledWhere(scheduledBefore),
          },
        },
        select: {
          amount: true,
          transaction: {
            select: {
              id: true,
              name: true,
              transactionType: true,
              amount: true,
              createdAt: true,
              occurredAt: true,
            },
          },
        },
      },
    },
    orderBy: {
      name: "asc",
    },
  });

  const scoped: Array<
    (typeof categories)[number] & {
      carry?: number;
      visibility?: MonthVisibility;
    }
  > = monthWindow
    ? await scopeCategoriesToMonth(tx, budgetId, categories, monthWindow)
    : categories;
  const formattedCategories = formatBudgetCategories(scoped);
  const carries = new Map(scoped.map((c) => [c.id, c.carry ?? 0]));

  // Sort categories: incomplete first, completed last, then alphabetically within each group
  return formattedCategories.sort((a, b) => {
    const isCompleted = (category: (typeof formattedCategories)[number]) =>
      getCategoryStatus(
        category.spentAmount,
        calculateCategoryAvailable({
          ...category,
          carry: carries.get(category.id),
        }),
      ) !== "open";
    const aIsCompleted = isCompleted(a);
    const bIsCompleted = isCompleted(b);

    // If completion status is different, incomplete comes first
    if (aIsCompleted !== bIsCompleted) {
      return aIsCompleted ? 1 : -1;
    }

    // If completion status is the same, sort alphabetically by category name
    return a.name.localeCompare(b.name);
  });
};

export const createBudgetCategory = async (
  tx: PrismaClientTx,
  budgetId: string,
  data: {
    categoryName: string;
    group: CategoryType;
    allocatedAmount: number;
    month?: string;
  },
  user: User & { accountId: string },
): Promise<Category> => {
  // Verify the budget belongs to the user
  const budget = await tx.budget.findFirst({
    where: {
      id: budgetId,
      accountId: user.accountId,
      deleted: null,
    },
  });

  if (!budget) {
    throw new HttpError("Budget not found", 404);
  }

  const monthWindow = resolveMonthWindow(budget.kind, data.month);
  const trimmedName = data.categoryName.trim();

  // Find matching default category if it exists, ignoring casing differences
  let defaultCategory = await tx.category.findFirst({
    where: {
      ...accountTemplates(user.accountId),
      name: { equals: trimmedName, mode: "insensitive" },
      group: data.group,
    },
  });

  // No matching default category yet — create one so future budget
  // categories with this name can link back to it too
  defaultCategory ??= await tx.category.create({
    data: {
      accountId: user.accountId,
      name: trimmedName,
      group: data.group,
    },
  });

  // Create the category with proper defaultCategoryId linking, using the
  // default category's canonical name rather than the raw typed casing
  const category = await tx.category.create({
    data: {
      budgetId: budgetId,
      name: defaultCategory.name,
      group: data.group,
      allocatedAmount: data.allocatedAmount,
      defaultCategoryId: defaultCategory.id,
      // Added while viewing another month: start it there, so a past month shows it and earlier months don't.
      ...(monthWindow &&
        (monthWindow.end < new Date() || monthWindow.start > new Date()) && {
          createdAt: monthWindow.start,
        }),
    },
  });

  return category;
};

// Copy selected categories (name, group, allocatedAmount) from one budget into
// another. Both budgets must belong to the user's account. Categories whose
// name+group already exist on the target are skipped so importing is idempotent.
export const importBudgetCategories = async (
  tx: PrismaClientTx,
  targetBudgetId: string,
  sourceBudgetId: string,
  categoryIds: string[],
  user: User & { accountId: string },
): Promise<{ created: Category[]; skipped: number }> => {
  const [targetBudget, sourceBudget] = await Promise.all([
    tx.budget.findFirst({
      where: { id: targetBudgetId, accountId: user.accountId, deleted: null },
    }),
    tx.budget.findFirst({
      where: { id: sourceBudgetId, accountId: user.accountId, deleted: null },
    }),
  ]);

  if (!targetBudget) {
    throw new HttpError("Budget not found", 404);
  }
  if (!sourceBudget) {
    throw new HttpError("Source budget not found", 404);
  }

  const sourceCategories = await tx.category.findMany({
    where: {
      id: { in: categoryIds },
      budgetId: sourceBudgetId,
      deleted: null,
    },
  });

  // Dedupe against categories already on the target budget (by group + name).
  const existingCategories = await tx.category.findMany({
    where: { budgetId: targetBudgetId, deleted: null },
    select: { name: true, group: true },
  });
  const keyOf = (group: CategoryType, name: string) =>
    `${group}:${name.toLowerCase()}`;
  const existingKeys = new Set(
    existingCategories.map((c) => keyOf(c.group, c.name)),
  );

  // Default category templates, for linking copied categories to their template.
  const defaultCategories = await tx.category.findMany({
    where: accountTemplates(user.accountId),
    select: { id: true, name: true, group: true },
  });
  const defaultIdByKey = new Map(
    defaultCategories.map((c) => [keyOf(c.group, c.name), c.id]),
  );

  const created: Category[] = [];
  let skipped = 0;

  for (const sourceCategory of sourceCategories) {
    const key = keyOf(sourceCategory.group, sourceCategory.name);
    if (existingKeys.has(key)) {
      skipped++;
      continue;
    }

    const category = await tx.category.create({
      data: {
        budgetId: targetBudgetId,
        name: sourceCategory.name,
        group: sourceCategory.group,
        allocatedAmount: sourceCategory.allocatedAmount ?? 0,
        defaultCategoryId: defaultIdByKey.get(key) ?? null,
      },
    });
    created.push(category);
    existingKeys.add(key);
  }

  return { created, skipped };
};

// Copy selected cards from one budget into another. Both budgets must belong to
// the user's account. Cards that already exist on the target (same owner, type,
// name and last four digits) are skipped so importing is idempotent. Spent
// amounts are not copied — they are derived from transactions.
export const importBudgetCards = async (
  tx: PrismaClientTx,
  targetBudgetId: string,
  sourceBudgetId: string,
  cardIds: string[],
  user: User & { accountId: string },
): Promise<{ created: Card[]; skipped: number }> => {
  const [targetBudget, sourceBudget] = await Promise.all([
    tx.budget.findFirst({
      where: { id: targetBudgetId, accountId: user.accountId, deleted: null },
    }),
    tx.budget.findFirst({
      where: { id: sourceBudgetId, accountId: user.accountId, deleted: null },
    }),
  ]);

  if (!targetBudget) {
    throw new HttpError("Budget not found", 404);
  }
  if (!sourceBudget) {
    throw new HttpError("Source budget not found", 404);
  }

  const sourceCards = await tx.card.findMany({
    where: {
      id: { in: cardIds },
      budgetId: sourceBudgetId,
      deleted: null,
    },
  });

  const existingCards = await tx.card.findMany({
    where: { budgetId: targetBudgetId, deleted: null },
    select: { name: true, cardType: true, userId: true, lastFourDigits: true },
  });
  const keyOf = (c: {
    userId: string;
    cardType: CardType;
    name: string;
    lastFourDigits: string | null;
  }) =>
    `${c.userId}:${c.cardType}:${c.name.toLowerCase()}:${c.lastFourDigits ?? ""}`;
  const existingKeys = new Set(existingCards.map(keyOf));

  const created: Card[] = [];
  let skipped = 0;

  for (const sourceCard of sourceCards) {
    const key = keyOf(sourceCard);
    if (existingKeys.has(key)) {
      skipped++;
      continue;
    }

    const lastFourDigits = sourceCard.lastFourDigits?.length
      ? sourceCard.lastFourDigits
      : null;

    // Keep the imported card linked to the same general card (resolving/
    // creating one if the source predates it)
    const defaultCardId =
      sourceCard.defaultCardId ??
      (
        await resolveDefaultCard(tx, {
          name: sourceCard.name,
          lastFourDigits,
          cardType: sourceCard.cardType,
          spendingLimit: sourceCard.spendingLimit,
          userId: sourceCard.userId,
        })
      ).id;

    const card = await tx.card.create({
      data: {
        name: sourceCard.name,
        lastFourDigits,
        cardType: sourceCard.cardType,
        spendingLimit: sourceCard.spendingLimit,
        userId: sourceCard.userId,
        budgetId: targetBudgetId,
        defaultCardId,
      },
    });
    created.push(card);
    existingKeys.add(key);
  }

  return { created, skipped };
};

/** Row-locks the budget's categories (or just `categoryId`) so month-plan writes and scripts/hide-backfill-gap-months.ts don't interleave. */
export const lockBudgetCategories = (
  tx: PrismaClientTx,
  budgetId: string,
  categoryId?: string,
) =>
  tx.$queryRaw`SELECT id FROM category WHERE "budgetId" = ${budgetId}
    ${categoryId ? Prisma.sql`AND id = ${categoryId}` : Prisma.empty}
    ORDER BY id FOR NO KEY UPDATE`;

export const updateBudgetCategory = async (
  tx: PrismaClientTx,
  budgetId: string,
  categoryId: string,
  data: UpdateBudgetCategoryData,
  user: User & { accountId: string },
): Promise<Category> => {
  // Verify the budget belongs to the user
  const budget = await tx.budget.findFirst({
    where: {
      id: budgetId,
      accountId: user.accountId,
      deleted: null,
    },
  });

  if (!budget) {
    throw new HttpError("Budget not found", 404);
  }

  await lockBudgetCategories(tx, budgetId, categoryId);
  // Verify the category exists and belongs to this budget
  const category = await tx.category.findFirst({
    where: {
      id: categoryId,
      budgetId: budgetId,
      deleted: null,
    },
  });

  if (!category) {
    throw new HttpError("Category not found", 404);
  }

  // Update the category directly
  const updateData: {
    allocatedAmount?: number;
    name?: string;
    group?: CategoryType;
    rollover?: boolean;
    hiddenFrom?: Date | null;
  } = {};

  const monthWindow = resolveMonthWindow(budget.kind, data.month);
  if (data.visibility) {
    if (!monthWindow) {
      throw new HttpError("Hiding needs a month of the monthly budget", 400);
    }
    const hiddenFrom = await setMonthVisibility(
      tx,
      category,
      toMonthKey(monthWindow.start),
      data.visibility,
    );
    if (hiddenFrom !== undefined) updateData.hiddenFrom = hiddenFrom;
  }
  if (data.allocatedAmount !== undefined && monthWindow) {
    await tx.categoryMonth.upsert({
      where: { categoryId_month: { categoryId, month: monthWindow.start } },
      create: {
        categoryId,
        month: monthWindow.start,
        assigned: data.allocatedAmount,
      },
      update: { assigned: data.allocatedAmount },
    });
  } else if (data.allocatedAmount !== undefined) {
    updateData.allocatedAmount = data.allocatedAmount;
  }
  if (data.name) {
    updateData.name = data.name;
  }
  if (data.group) {
    updateData.group = data.group;
  }
  if (data.rollover !== undefined) {
    updateData.rollover = data.rollover;
  }

  const updatedCategory = await tx.category.update({
    where: {
      id: categoryId,
    },
    data: updateData,
  });

  return updatedCategory;
};

/**
 * Hides `month` only, hides it and every later month, or shows `month` again (an
 * open-ended hide that began earlier keeps those earlier months hidden). Returns the
 * category's new `hiddenFrom`, or undefined when it doesn't change.
 */
const setMonthVisibility = async (
  tx: PrismaClientTx,
  category: Category,
  month: MonthKey,
  visibility: CategoryVisibilityChange,
): Promise<Date | null | undefined> => {
  const start = getMonthWindow(month).start;
  const hiddenOnward = !!category.hiddenFrom && category.hiddenFrom <= start;
  const planned = {
    ...category,
    months: await tx.categoryMonth.findMany({
      where: { categoryId: category.id, month: { lte: start } },
      select: { month: true, assigned: true, hidden: true },
    }),
  };
  const hideMonth = (row: { month: Date; assigned: number }) =>
    tx.categoryMonth.upsert({
      where: {
        categoryId_month: { categoryId: category.id, month: row.month },
      },
      create: { categoryId: category.id, ...row, hidden: true },
      update: { hidden: true },
    });

  if (visibility === "hide-onward") {
    return hiddenOnward ? undefined : start;
  }
  if (visibility === "hide-month") {
    await hideMonth({
      month: start,
      assigned: plannedForMonth(planned, month),
    });
    return undefined;
  }

  const kept = monthsKeptHidden(planned, month);
  if (kept.length > 0) {
    await tx.categoryMonth.updateMany({
      where: {
        categoryId: category.id,
        month: { gte: kept[0]!.month, lt: start },
      },
      data: { hidden: true },
    });
    await tx.categoryMonth.createMany({
      data: kept.map((row) => ({
        categoryId: category.id,
        ...row,
        hidden: true,
      })),
      skipDuplicates: true,
    });
  }
  await tx.categoryMonth.updateMany({
    where: { categoryId: category.id, month: start },
    data: { hidden: false },
  });
  return hiddenOnward ? null : undefined;
};

/** The continuous budget's categories with their plans up to `monthParam` and all their spending. */
const loadQuickFillCategories = async (
  tx: PrismaClientTx,
  budgetId: string,
  monthParam: string,
): Promise<{ month: MonthKey; categories: QuickFillCategory[] }> => {
  const month = parseMonthKey(monthParam);
  if (!month) throw new HttpError("Invalid month, expected YYYY-MM", 400);

  const budget = await tx.budget.findFirstOrThrow({
    where: { id: budgetId },
    select: { kind: true },
  });
  if (budget.kind !== BudgetKind.CONTINUOUS) {
    throw new HttpError("Only the monthly budget can be filled by month", 400);
  }

  const window = getMonthWindow(month);
  const categories = await tx.category.findMany({
    where: { budgetId, deleted: null },
    select: {
      id: true,
      createdAt: true,
      allocatedAmount: true,
      hiddenFrom: true,
      months: {
        where: { month: { lte: window.start } },
        select: { month: true, assigned: true, hidden: true },
      },
      transactions: {
        where: { deleted: null },
        select: {
          transactionType: true,
          amount: true,
          createdAt: true,
          occurredAt: true,
        },
      },
      transactionSplits: {
        where: { transaction: { deleted: null } },
        select: {
          amount: true,
          transaction: {
            select: {
              transactionType: true,
              amount: true,
              createdAt: true,
              occurredAt: true,
            },
          },
        },
      },
    },
  });

  return { month, categories };
};

/** The month's planned total now, and after each fill source (null where the fill would be refused). */
export const previewBudgetMonthFill = async (
  tx: PrismaClientTx,
  budgetId: string,
  monthParam: string,
): Promise<QuickFillPreview> => {
  const { month, categories } = await loadQuickFillCategories(
    tx,
    budgetId,
    monthParam,
  );
  const totals = Object.fromEntries(
    QUICK_FILL_SOURCES.map((source) => {
      const fill = computeQuickFill(source, categories, month);
      return [
        source,
        quickFillRefusal(fill)
          ? null
          : plannedTotalForMonth(categories, month, fill),
      ];
    }),
  ) as QuickFillPreview["totals"];
  return { planned: plannedTotalForMonth(categories, month), totals };
};

/** Sets the month's planned amount on every category with history, from `source`; 400 if none has any. */
export const fillBudgetMonth = async (
  tx: PrismaClientTx,
  budgetId: string,
  monthParam: string,
  source: QuickFillSource,
): Promise<{ filled: number }> => {
  await lockBudgetCategories(tx, budgetId);
  const { month, categories } = await loadQuickFillCategories(
    tx,
    budgetId,
    monthParam,
  );
  const window = getMonthWindow(month);
  const fill = computeQuickFill(source, categories, month);
  const refusal = quickFillRefusal(fill);
  if (refusal) throw new HttpError(refusal, 400);

  for (const [categoryId, assigned] of fill) {
    await tx.categoryMonth.upsert({
      where: { categoryId_month: { categoryId, month: window.start } },
      create: { categoryId, month: window.start, assigned },
      update: { assigned },
    });
  }

  return { filled: fill.size };
};

export const deleteBudgetCategory = async (
  tx: PrismaClientTx,
  budgetId: string,
  categoryId: string,
  user: User & { accountId: string },
): Promise<Category> => {
  // Verify the budget belongs to the user
  const budget = await tx.budget.findFirst({
    where: {
      id: budgetId,
      accountId: user.accountId,
      deleted: null,
    },
  });

  if (!budget) {
    throw new HttpError("Budget not found", 404);
  }

  // Split legs count too: their parent transaction has no categoryId.
  const [transactionCount, splitCount] = await Promise.all([
    tx.transaction.count({
      where: { budgetId, categoryId, deleted: null },
    }),
    tx.transactionSplit.count({
      where: { categoryId, transaction: { deleted: null } },
    }),
  ]);

  if (transactionCount + splitCount > 0) {
    throw new HttpError(
      "Cannot delete category with existing transactions",
      400,
    );
  }

  // Soft delete the category
  const category = await tx.category.update({
    where: {
      id: categoryId,
      budgetId: budgetId,
      deleted: null,
    },
    data: {
      deleted: new Date(),
    },
  });

  return category;
};

export const getBudgetTransactions = async (
  tx: PrismaClient,
  budgetId: string,
  month?: string | null,
): Promise<
  (Transaction & {
    category: Category | null;
    Budget: Budget;
    splits: TransactionSplitWithCategory[];
    card: { cardType: CardType } | null;
  })[]
> => {
  const monthWindow = await resolveBudgetMonthWindow(tx, budgetId, month);
  const transactions = await tx.transaction.findMany({
    where: { budgetId: budgetId, deleted: null },
    include: {
      category: true,
      Budget: true,
      card: { select: { cardType: true } },
      linkedTransaction: { select: { card: { select: { cardType: true } } } },
      // So the UI can render a split breakdown per transaction row.
      splits: {
        include: {
          category: {
            include: {
              defaultCategory: true,
            },
          },
        },
      },
    },
    orderBy: [
      { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
      { createdAt: "desc" as const },
    ],
  });
  return monthWindow
    ? transactions.filter((transaction) =>
        isWithinWindow(transaction, monthWindow),
      )
    : transactions;
};

export const getBudgetCards = async (
  tx: PrismaClient,
  budgetId: string,
  excludeCardPayments = false,
  month?: string | null,
  scheduledBefore: Date | null = null,
): Promise<Card[]> => {
  const monthWindow = await resolveBudgetMonthWindow(tx, budgetId, month);
  const cards = await tx.card.findMany({
    where: {
      budgetId: budgetId,
      deleted: null,
    },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          firstName: true,
          lastName: true,
        },
      },
      transactions: {
        where: {
          deleted: null,
          ...notScheduledWhere(scheduledBefore),
        },
        select: {
          amount: true,
          transactionType: true,
          paymentLeg: true,
          occurredAt: true,
          createdAt: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  // Calculate amountSpent for each card by summing related transactions
  return cards.map((card) =>
    calculateCardFinancials(
      card,
      cardTransactionsInWindow(
        excludeCardPayments
          ? withoutCardPayments(card.transactions)
          : card.transactions,
        monthWindow,
      ),
    ),
  );
};
