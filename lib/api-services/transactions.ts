import {
  type Prisma,
  type User,
  CardPaymentLeg,
  CardType,
  TransactionType,
} from "@prisma/client";
import {
  normalizeSplits,
  splitsRefusal,
  type CreateTransactionSchema,
  type UpdateTransactionSchema,
  type CreateCardPaymentSchema,
  type UpdateCardPaymentSchema,
  type CreateTransactionsBatchSchema,
  type TransactionSplitInput,
} from "@/lib/api-schemas/transactions";
import type { PrismaClientTx } from "../prisma";
import { HttpError } from "../errors";
import { lockAccountCards } from "./cards";
import { toIsoDateString } from "../utils/csv";
import { receivesCardPayment } from "../utils/transactions";
import { isDebitCard } from "../utils/cards";
import {
  duplicateKey,
  normalizeName,
  type ImportRowContext,
  type NamedRef,
} from "../utils/transaction-import";

// Every transaction we return includes its splits + each split's category
// (with its default category), so callers never need a second fetch to
// render a split breakdown. Exported so other services querying Transaction
// directly (e.g. getCardTransactions in cards.ts) can reuse the same shape.
/**
 * Budget-level transactions: drops split purchases, which are category spending.
 * Split income stays; its splits only tag categories it funds.
 */
export const notSplitSpendingWhere = {
  OR: [{ splits: { none: {} } }, { transactionType: TransactionType.INCOME }],
} satisfies Prisma.TransactionWhereInput;

export const splitsInclude = {
  splits: {
    include: {
      category: {
        include: {
          defaultCategory: true,
        },
      },
    },
  },
} as const;

const transactionInclude = {
  category: {
    include: {
      defaultCategory: true,
    },
  },
  Budget: true,
  card: { select: { cardType: true } },
  linkedTransaction: { select: { card: { select: { cardType: true } } } },
  ...splitsInclude,
} as const;

// Every split categoryId must belong to the transaction's own budget.
async function validateSplitCategoriesBelongToBudget(
  tx: PrismaClientTx,
  budgetId: string,
  splits: TransactionSplitInput[],
): Promise<void> {
  const categoryIds = [...new Set(splits.map((split) => split.categoryId))];

  const categories = await tx.category.findMany({
    where: {
      id: { in: categoryIds },
      budgetId,
      deleted: null,
    },
    select: { id: true },
  });

  if (categories.length !== categoryIds.length) {
    const foundIds = new Set(categories.map((c) => c.id));
    const missing = categoryIds.filter((id) => !foundIds.has(id));
    throw new HttpError(
      "One or more split categories do not belong to this budget",
      400,
      { missingCategoryIds: missing },
    );
  }
}

export const getTransactions = async (
  tx: PrismaClientTx,
  accountId: string,
  pagination?: { page: number; limit: number; offset: number },
) => {
  const where = {
    accountId,
    deleted: null,
  };

  const include = transactionInclude;

  const orderBy = [
    { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
    { createdAt: "desc" as const },
  ];

  if (pagination) {
    const [transactions, totalCount] = await Promise.all([
      tx.transaction.findMany({
        where,
        include,
        orderBy,
        skip: pagination.offset,
        take: pagination.limit,
      }),
      tx.transaction.count({ where }),
    ]);

    return { transactions, totalCount };
  } else {
    // For backward compatibility, return all transactions
    const transactions = await tx.transaction.findMany({
      where,
      include,
      orderBy,
    });
    return { transactions, totalCount: transactions.length };
  }
};

// Columns emitted by the CSV export, in order. Kept here (not in the route)
// so the shape is unit-testable and the header/row builders stay aligned.
export const EXPORT_COLUMNS = [
  "Date",
  "Name",
  "Description",
  "Amount",
  "Type",
  "Category",
  "Card",
  "Budget",
] as const;

/**
 * Returns every (non-deleted) transaction for the account as ordered CSV
 * field arrays plus the header row, ready to hand to `buildCsv`. Category and
 * card NAMES are emitted (never ids); split transactions list their split
 * categories joined by "; ". Dates are the ISO date of `occurredAt`
 * (falling back to `createdAt`).
 */
export const getTransactionsForExport = async (
  tx: PrismaClientTx,
  accountId: string,
): Promise<{ headers: string[]; rows: (string | number)[][] }> => {
  const transactions = await tx.transaction.findMany({
    where: { accountId, deleted: null },
    include: {
      category: { select: { name: true } },
      card: { select: { name: true } },
      Budget: { select: { name: true } },
      splits: { include: { category: { select: { name: true } } } },
    },
    orderBy: [
      { occurredAt: { sort: "desc" as const, nulls: "last" as const } },
      { createdAt: "desc" as const },
    ],
  });

  const rows = transactions.map((t): (string | number)[] => {
    const categoryLabel =
      t.splits.length > 0
        ? t.splits.map((s) => s.category.name).join("; ")
        : (t.category?.name ?? "");

    return [
      toIsoDateString(t.occurredAt ?? t.createdAt),
      t.name ?? "",
      t.description ?? "",
      t.amount,
      t.transactionType,
      categoryLabel,
      t.card?.name ?? "",
      t.Budget?.name ?? "",
    ];
  });

  return { headers: [...EXPORT_COLUMNS], rows };
};

/**
 * Loads everything the import preview/commit needs for a given budget:
 * validates the budget belongs to the account (and is ACTIVE), then builds
 * the case-insensitive category/card lookups and the set of existing
 * (date+amount+name) keys used for duplicate detection.
 */
export const getImportContext = async (
  tx: PrismaClientTx,
  accountId: string,
  budgetId: string,
): Promise<{ budgetName: string; context: ImportRowContext }> => {
  const budget = await tx.budget.findFirst({
    where: { id: budgetId, accountId, deleted: null },
    select: { id: true, name: true, status: true },
  });

  if (!budget) {
    throw new HttpError("Budget not found", 404);
  }
  if (budget.status !== "ACTIVE") {
    throw new HttpError(
      "Transactions can only be imported into an active budget",
      400,
    );
  }

  const [categories, cards, existing] = await Promise.all([
    tx.category.findMany({
      where: { budgetId, deleted: null },
      select: { id: true, name: true },
    }),
    tx.card.findMany({
      where: { budgetId, deleted: null },
      select: { id: true, name: true },
    }),
    tx.transaction.findMany({
      where: { accountId, deleted: null },
      select: {
        name: true,
        amount: true,
        occurredAt: true,
        createdAt: true,
      },
    }),
  ]);

  const categoriesByName = new Map<string, NamedRef>();
  for (const c of categories) {
    // First match wins so a budget's own category name is stable.
    const key = normalizeName(c.name);
    if (!categoriesByName.has(key)) categoriesByName.set(key, c);
  }

  const cardsByName = new Map<string, NamedRef>();
  for (const c of cards) {
    const key = normalizeName(c.name);
    if (!cardsByName.has(key)) cardsByName.set(key, c);
  }

  const existingKeys = new Set<string>();
  for (const t of existing) {
    const iso = toIsoDateString(t.occurredAt ?? t.createdAt);
    if (iso) existingKeys.add(duplicateKey(iso, t.amount, t.name ?? ""));
  }

  return {
    budgetName: budget.name,
    context: { categoriesByName, cardsByName, existingKeys },
  };
};

/** 404 unless the budget is one of the account's live budgets. */
export const assertOwnedBudget = async (
  tx: PrismaClientTx,
  accountId: string,
  budgetId: string,
) => {
  const budget = await tx.budget.findFirst({
    where: { id: budgetId, accountId, deleted: null },
    select: { status: true },
  });
  if (!budget) {
    throw new HttpError("Budget not found", 404);
  }
  return budget;
};

// Transactions may only be added to, or moved into, one of the account's active budgets.
const assertWritableBudget = async (
  tx: PrismaClientTx,
  accountId: string,
  budgetId: string,
) => {
  const budget = await assertOwnedBudget(tx, accountId, budgetId);
  if (budget.status !== "ACTIVE") {
    throw new HttpError(
      "Transactions can only be added to an active budget",
      400,
    );
  }
};

/** 404 unless the category is in one of the account's budgets (or in `budgetId` when given). */
export const assertOwnedCategory = async (
  tx: PrismaClientTx,
  accountId: string,
  categoryId: string,
  budgetId?: string,
) => {
  const category = await tx.category.findFirst({
    where: {
      id: categoryId,
      deleted: null,
      budget: { accountId, deleted: null, ...(budgetId && { id: budgetId }) },
    },
    select: { id: true },
  });
  if (!category) {
    throw new HttpError("Category not found", 404);
  }
};

/** 404 unless the card is in one of the account's budgets or is a general card of an account member; with `budgetId`, only a card of that budget. */
export const assertOwnedCard = async (
  tx: PrismaClientTx,
  accountId: string,
  cardId: string,
  budgetId?: string,
) => {
  const card = await tx.card.findFirst({
    where: {
      id: cardId,
      deleted: null,
      ...(budgetId
        ? { budgetId, budget: { accountId } }
        : {
            OR: [
              { budget: { accountId } },
              {
                budgetId: null,
                user: { accountUsers: { some: { accountId } } },
              },
            ],
          }),
    },
    select: { id: true, cardType: true },
  });
  if (!card) {
    throw new HttpError("Card not found", 404);
  }
  return card;
};

// Ready to Assign only counts income on a debit card, so only that income may fund categories.
const assertIncomeCanFund = (card: { cardType: CardType } | null) => {
  if (!card || !isDebitCard(card)) {
    throw new HttpError("Only income on a debit card can fund a category", 400);
  }
};

const isCreditCardType = (cardType: CardType | undefined) =>
  cardType === CardType.CREDIT || cardType === CardType.BUSINESS_CREDIT;

// Both cards must be on the budget, paying from debit/cash into credit.
const assertCardPaymentCards = async (
  tx: PrismaClientTx,
  accountId: string,
  fromCardId: string,
  toCardId: string,
  budgetId: string,
) => {
  if (fromCardId === toCardId) {
    throw new HttpError("Pick two different cards", 400);
  }
  const from = await assertOwnedCard(tx, accountId, fromCardId, budgetId);
  await assertOwnedCard(tx, accountId, toCardId, budgetId);
  if (isCreditCardType(from.cardType)) {
    throw new HttpError("Money can only move out of a debit or cash card", 400);
  }
};

const nonEmpty = (value: string | null | undefined): value is string =>
  !!value && value.trim() !== "";

/** The other live leg of a card payment, linked from either side. */
export const cardPaymentPartnerWhere = (
  accountId: string,
  leg: { id: string; linkedTransactionId: string | null },
): Prisma.TransactionWhereInput => ({
  accountId,
  deleted: null,
  transactionType: TransactionType.CARD_PAYMENT,
  id: { not: leg.id },
  OR: [
    ...(leg.linkedTransactionId ? [{ id: leg.linkedTransactionId }] : []),
    { linkedTransactionId: leg.id },
  ],
});

export const createTransaction = async (
  tx: PrismaClientTx,
  data: CreateTransactionSchema,
  user: User & { accountId: string },
) => {
  await assertWritableBudget(tx, user.accountId, data.budgetId);
  return insertTransaction(tx, data, user);
};

const insertTransaction = async (
  tx: PrismaClientTx,
  data: CreateTransactionSchema,
  user: User & { accountId: string },
) => {
  // Held to commit so a card merge can't fold the card away between the check and the insert.
  await lockAccountCards(tx, user.accountId);
  const hasSplits = !!data.splits && data.splits.length > 0;

  if (hasSplits) {
    // data.splits is guaranteed defined by hasSplits, but narrow for TS.
    await validateSplitCategoriesBelongToBudget(
      tx,
      data.budgetId,
      data.splits!,
    );
  } else if (nonEmpty(data.categoryId)) {
    await assertOwnedCategory(
      tx,
      user.accountId,
      data.categoryId,
      data.budgetId,
    );
  }
  const card = nonEmpty(data.cardId)
    ? await assertOwnedCard(tx, user.accountId, data.cardId, data.budgetId)
    : null;
  if (hasSplits && data.transactionType === TransactionType.INCOME) {
    assertIncomeCanFund(card);
  }

  // Create the transaction first
  const transaction = await tx.transaction.create({
    data: {
      name: data.name,
      description: data.description,
      amount: data.amount,
      budgetId: data.budgetId,
      categoryId:
        hasSplits || !data.categoryId || data.categoryId.trim() === ""
          ? null
          : data.categoryId,
      cardId: data.cardId && data.cardId.trim() !== "" ? data.cardId : null,
      accountId: user.accountId,
      userId: user.id,
      transactionType: data.transactionType ?? TransactionType.REGULAR,
      createdAt: data.createdAt ? new Date(data.createdAt) : new Date(),
      occurredAt: data.occurredAt ? new Date(data.occurredAt) : undefined,
      ...(hasSplits && {
        splits: {
          createMany: {
            data: data.splits!.map((split) => ({
              categoryId: split.categoryId,
              amount: split.amount,
              note: split.note,
            })),
          },
        },
      }),
    },
    include: transactionInclude,
  });

  return transaction;
};

export const createTransactionsBatch = async (
  tx: PrismaClientTx,
  data: CreateTransactionsBatchSchema,
  user: User & { accountId: string },
) => {
  // Sequential within the caller's prisma.$transaction so the whole receipt
  // either lands or doesn't — no half-saved splits.
  const budgetIds = new Set(data.transactions.map((t) => t.budgetId));
  for (const budgetId of budgetIds) {
    await assertWritableBudget(tx, user.accountId, budgetId);
  }
  const created = [];
  for (const transaction of data.transactions) {
    created.push(await insertTransaction(tx, transaction, user));
  }
  return created;
};

export async function updateTransaction(
  tx: PrismaClientTx,
  id: string,
  data: UpdateTransactionSchema,
  user: User & { accountId: string },
) {
  // Before the read: an unchanged cardId is written back without a check, so a fold in between would be undone.
  await lockAccountCards(tx, user.accountId);
  const current = await tx.transaction.findFirst({
    where: { id, accountId: user.accountId, deleted: null },
    select: {
      amount: true,
      budgetId: true,
      categoryId: true,
      cardId: true,
      transactionType: true,
      splits: { select: { amount: true, categoryId: true } },
    },
  });
  if (!current) {
    throw new HttpError(
      "Transaction does not exist or is not in user's account",
      404,
    );
  }

  // Both legs must change together, which only the card-payment route does.
  if (
    current.transactionType === TransactionType.CARD_PAYMENT ||
    data.transactionType === TransactionType.CARD_PAYMENT
  ) {
    throw new HttpError(
      "Card payments are recorded and edited from the card payment form",
      400,
    );
  }

  const hasSplits = !!data.splits && data.splits.length > 0;
  // `splits: []` clears an income's category tags.
  const clearsSplits =
    !hasSplits && (data.splits !== undefined || nonEmpty(data.categoryId));

  const finalBudgetId = data.budgetId ?? current.budgetId;
  const movesBudget = finalBudgetId !== current.budgetId;
  if (movesBudget) {
    await assertWritableBudget(tx, user.accountId, finalBudgetId);
    if (current.splits.length > 0 && !hasSplits && !clearsSplits) {
      throw new HttpError(
        "Moving a split transaction to another budget requires new splits or a category",
        400,
      );
    }
  }

  // A category must sit in the transaction's final budget whenever it is set or the budget changes.
  const finalCategoryId = data.categoryId ?? current.categoryId;
  if (
    !hasSplits &&
    nonEmpty(finalCategoryId) &&
    (movesBudget || finalCategoryId !== current.categoryId)
  ) {
    await assertOwnedCategory(
      tx,
      user.accountId,
      finalCategoryId,
      finalBudgetId,
    );
  }
  const finalCardId = data.cardId ?? current.cardId;
  const checkedCard =
    nonEmpty(finalCardId) && (movesBudget || finalCardId !== current.cardId)
      ? await assertOwnedCard(tx, user.accountId, finalCardId, finalBudgetId)
      : undefined;

  const finalTransactionType = data.transactionType ?? current.transactionType;
  const finalAmount = data.amount ?? current.amount;
  const splits =
    data.splits && normalizeSplits(finalTransactionType, data.splits);
  if (splits !== undefined) {
    const refusal = splitsRefusal(finalTransactionType, splits, finalAmount);
    if (refusal) throw new HttpError(refusal.message, 400);
    if (hasSplits) {
      await validateSplitCategoriesBelongToBudget(tx, finalBudgetId, splits);
    }
  } else if (
    !clearsSplits &&
    (data.amount !== undefined || data.transactionType !== undefined)
  ) {
    // The payload keeps the stored splits but changes a field they depend on.
    if (current.splits.length > 0) {
      // Income splits fund categories and purchase splits spend from them, so
      // the same rows can't silently switch meaning.
      if (
        (finalTransactionType === TransactionType.INCOME) !==
        (current.transactionType === TransactionType.INCOME)
      ) {
        throw new HttpError(
          "Changing between income and spending needs new splits or a category",
          400,
        );
      }
      const refusal = splitsRefusal(
        finalTransactionType,
        current.splits,
        finalAmount,
      );
      if (refusal) throw new HttpError(refusal.message, 400);
    }
  }

  const fundsAfterUpdate =
    finalTransactionType === TransactionType.INCOME &&
    (hasSplits ||
      (data.splits === undefined &&
        !clearsSplits &&
        current.splits.length > 0));
  if (fundsAfterUpdate) {
    assertIncomeCanFund(
      checkedCard ??
        (nonEmpty(finalCardId)
          ? await assertOwnedCard(
              tx,
              user.accountId,
              finalCardId,
              finalBudgetId,
            )
          : null),
    );
  }

  return await tx.transaction.update({
    where: {
      id,
      accountId: user.accountId,
      deleted: null,
    },
    data: {
      name: data.name,
      description: data.description,
      amount: data.amount,
      budgetId: data.budgetId,
      categoryId: hasSplits
        ? null
        : data.categoryId === undefined
          ? undefined
          : nonEmpty(data.categoryId)
            ? data.categoryId
            : null,
      cardId:
        data.cardId === undefined
          ? undefined
          : nonEmpty(data.cardId)
            ? data.cardId
            : null,
      createdAt: data.createdAt ? new Date(data.createdAt) : undefined,
      occurredAt: data.occurredAt ? new Date(data.occurredAt) : undefined,
      transactionType: data.transactionType,
      ...(hasSplits
        ? {
            splits: {
              deleteMany: {},
              createMany: {
                data: splits!.map((split) => ({
                  categoryId: split.categoryId,
                  amount: split.amount,
                  note: split.note,
                })),
              },
            },
          }
        : clearsSplits
          ? { splits: { deleteMany: {} } }
          : {}),
    },
    include: transactionInclude,
  });
}

export async function deleteTransaction(
  tx: PrismaClientTx,
  id: string,
  user: User & { accountId: string },
) {
  const deleted = new Date();
  const transaction = await tx.transaction.update({
    where: {
      id,
      accountId: user.accountId,
      deleted: null,
    },
    data: { deleted },
  });

  // A card payment is two linked rows; deleting either removes both.
  if (transaction.transactionType === TransactionType.CARD_PAYMENT) {
    await tx.transaction.updateMany({
      where: cardPaymentPartnerWhere(user.accountId, transaction),
      data: { deleted },
    });
  }

  return transaction;
}

export async function createCardPayment(
  tx: PrismaClientTx,
  data: CreateCardPaymentSchema,
  user: User & { accountId: string },
) {
  await lockAccountCards(tx, user.accountId);
  await assertWritableBudget(tx, user.accountId, data.budgetId);
  await assertCardPaymentCards(
    tx,
    user.accountId,
    data.fromCardId,
    data.toCardId,
    data.budgetId,
  );

  // Create two linked transactions, both storing the positive payment amount
  // (enforced by createCardPaymentSchema). Card balance math interprets a
  // CARD_PAYMENT by its paymentLeg: money out on the FROM card, money in on the TO card.
  const fromTransaction = await tx.transaction.create({
    data: {
      name: data.name ?? `Payment from ${data.fromCardId}`,
      description: data.description ?? `Card payment to ${data.toCardId}`,
      amount: data.amount,
      budgetId: data.budgetId,
      categoryId: null, // No category for card payments
      cardId: data.fromCardId,
      accountId: user.accountId,
      userId: user.id,
      transactionType: TransactionType.CARD_PAYMENT,
      paymentLeg: CardPaymentLeg.FROM,
      createdAt: data.createdAt ? new Date(data.createdAt) : new Date(),
      occurredAt: data.occurredAt ? new Date(data.occurredAt) : undefined,
    },
    include: transactionInclude,
  });

  const toTransaction = await tx.transaction.create({
    data: {
      name: data.name ?? `Payment to ${data.toCardId}`,
      description: data.description ?? `Card payment from ${data.fromCardId}`,
      amount: data.amount,
      budgetId: data.budgetId,
      categoryId: null, // No category for card payments
      cardId: data.toCardId,
      accountId: user.accountId,
      userId: user.id,
      transactionType: TransactionType.CARD_PAYMENT,
      paymentLeg: CardPaymentLeg.TO,
      linkedTransactionId: fromTransaction.id, // Link to the source transaction
      createdAt: data.createdAt ? new Date(data.createdAt) : new Date(),
      occurredAt: data.occurredAt ? new Date(data.occurredAt) : undefined,
    },
    include: transactionInclude,
  });

  // Update the source transaction to link to the destination transaction
  await tx.transaction.update({
    where: { id: fromTransaction.id },
    data: { linkedTransactionId: toTransaction.id },
  });

  return {
    fromTransaction,
    toTransaction,
  };
}

const cardPaymentLegSelect = {
  id: true,
  name: true,
  description: true,
  amount: true,
  budgetId: true,
  cardId: true,
  occurredAt: true,
  linkedTransactionId: true,
  card: { select: { cardType: true } },
  paymentLeg: true,
} as const;

/** Both legs of the card payment that `id` (either leg) belongs to, split by which side receives. */
export async function getCardPaymentPair(
  tx: PrismaClientTx,
  accountId: string,
  id: string,
) {
  const leg = await tx.transaction.findFirst({
    where: {
      accountId,
      deleted: null,
      transactionType: TransactionType.CARD_PAYMENT,
      id,
    },
    select: cardPaymentLegSelect,
  });
  if (!leg) {
    throw new HttpError("Card payment not found", 404);
  }

  const partner = await tx.transaction.findFirst({
    where: cardPaymentPartnerWhere(accountId, leg),
    select: cardPaymentLegSelect,
  });
  if (!partner) {
    throw new HttpError(
      "This payment isn't linked to a payment on another card, so it can't be edited. Delete it and record the payment again.",
      409,
    );
  }
  // Older payments stored negative legs, and older edits could move one leg to another budget.
  if (
    leg.budgetId !== partner.budgetId ||
    leg.amount <= 0 ||
    partner.amount <= 0
  ) {
    throw new HttpError(
      "This payment's two sides don't match, so it can't be edited. Delete it and record the payment again.",
      409,
    );
  }

  const receives = (l: typeof leg) =>
    receivesCardPayment(l.card?.cardType, l.paymentLeg);
  if (receives(leg) === receives(partner)) {
    throw new HttpError(
      "Can't tell which side of this payment sent the money. Delete it and record it again.",
      409,
    );
  }

  return receives(leg)
    ? { from: partner, to: leg }
    : { from: leg, to: partner };
}

export async function updateCardPayment(
  tx: PrismaClientTx,
  id: string,
  data: UpdateCardPaymentSchema,
  user: User & { accountId: string },
) {
  await lockAccountCards(tx, user.accountId);
  const { from, to } = await getCardPaymentPair(tx, user.accountId, id);
  await assertWritableBudget(tx, user.accountId, from.budgetId);
  await assertCardPaymentCards(
    tx,
    user.accountId,
    data.fromCardId,
    data.toCardId,
    from.budgetId,
  );

  const shared = {
    name: data.name,
    description: data.description,
    amount: data.amount,
    occurredAt: data.occurredAt ? new Date(data.occurredAt) : undefined,
  };

  const fromTransaction = await tx.transaction.update({
    where: { id: from.id, accountId: user.accountId, deleted: null },
    data: {
      ...shared,
      cardId: data.fromCardId,
      paymentLeg: CardPaymentLeg.FROM,
    },
    include: transactionInclude,
  });
  const toTransaction = await tx.transaction.update({
    where: { id: to.id, accountId: user.accountId, deleted: null },
    data: { ...shared, cardId: data.toCardId, paymentLeg: CardPaymentLeg.TO },
    include: transactionInclude,
  });

  return { fromTransaction, toTransaction };
}
