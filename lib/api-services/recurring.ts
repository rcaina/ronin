import {
  TransactionType,
  type Prisma,
  type PrismaClient,
  type User,
} from "@prisma/client";
import {
  normalizeSplits,
  splitsRefusal,
  type TransactionSplitInput,
} from "@/lib/api-schemas/transactions";
import type {
  CreateRecurringTransactionSchema,
  UpdateRecurringTransactionSchema,
} from "@/lib/api-schemas/recurring";
import type { PrismaClientTx } from "../prisma";
import { HttpError } from "../errors";
import { getAccountEntitlements } from "./entitlements";
import { isPremium } from "../utils/entitlements";
import {
  categorizeOccurrence,
  computeDueOccurrences,
  findBudgetForOccurrence,
  getAnchorDay,
  getTemplateBudgetId,
  previewUpcomingOccurrences,
  startDateRefusal,
  type BudgetWindow,
} from "../utils/recurring";
import {
  evaluateRecurringPosted,
  type NotificationTarget,
} from "../utils/notifications";
import { notifyRecurringPosted, pushNotifications } from "./notifications";
import {
  assertIncomeCanFund,
  assertOwnedCard,
  assertOwnedCategory,
  validateSplitCategoriesBelongToBudget,
} from "./transactions";
import { isDebitCard } from "../utils/cards";
import { combineSplits } from "../utils/transactions";
import { combineRecurringSplits } from "./splits";
import {
  incomeCategoryAsSplits,
  planTransactionUpdate,
} from "../utils/transaction-update";
import { lockAccountCards, resolveBudgetCard } from "./cards";

const recurringInclude = {
  category: {
    include: {
      defaultCategory: true,
    },
  },
  card: true,
  splits: { include: { category: true } },
} as const;

const postingInclude = {
  category: { select: { id: true, budgetId: true, deleted: true } },
  splits: {
    select: {
      amount: true,
      note: true,
      category: { select: { id: true, budgetId: true, deleted: true } },
    },
  },
} as const;

type PostableTemplate = Prisma.RecurringTransactionGetPayload<{
  include: typeof postingInclude;
}>;

export const getRecurringTransactions = async (
  tx: PrismaClientTx,
  accountId: string,
) => {
  const templates = await tx.recurringTransaction.findMany({
    where: { accountId, deleted: null },
    include: recurringInclude,
    orderBy: { createdAt: "desc" },
  });

  const activeBudgets: BudgetWindow[] = await tx.budget.findMany({
    where: { accountId, deleted: null, status: "ACTIVE" },
    select: { id: true, status: true, startAt: true, endAt: true },
  });

  const now = new Date();

  return templates.map((template) => ({
    ...template,
    upcomingOccurrences: previewUpcomingOccurrences(template, 3),
    // Overdue and no ACTIVE budget currently covers the next occurrence —
    // surfaced in the UI as "needs a budget" rather than silently stalling.
    needsBudget:
      !template.paused &&
      template.nextRunAt.getTime() <= now.getTime() &&
      findBudgetForOccurrence(
        template.nextRunAt,
        activeBudgets,
        getTemplateBudgetId(template),
      ) === null,
  }));
};

const getOwnedRecurringTransaction = async (
  tx: PrismaClientTx,
  id: string,
  user: User & { accountId: string },
) => {
  const template = await tx.recurringTransaction.findFirst({
    where: { id, accountId: user.accountId, deleted: null },
    include: { splits: { select: { amount: true, categoryId: true } } },
  });
  if (!template) {
    throw new HttpError("Recurring transaction not found", 404);
  }
  return template;
};

/** Every split category must be in one of the account's budgets, the same one. */
const assertSplitCategories = async (
  tx: PrismaClientTx,
  accountId: string,
  splits: TransactionSplitInput[],
) => {
  const { budgetId } = await assertOwnedCategory(
    tx,
    accountId,
    splits[0]!.categoryId,
  );
  await validateSplitCategoriesBelongToBudget(tx, budgetId!, splits);
};

const toUTCDay = (date: Date): string => date.toISOString().slice(0, 10);

const assertStartDate = (nextRunAt: Date) => {
  const refused = startDateRefusal(nextRunAt, new Date());
  if (refused) throw new HttpError(refused, 400);
};

const toSplitRows = (splits: TransactionSplitInput[]) => ({
  createMany: {
    data: splits.map(({ categoryId, amount, note }) => ({
      categoryId,
      amount,
      note,
    })),
  },
});

export const createRecurringTransaction = async (
  tx: PrismaClientTx,
  data: CreateRecurringTransactionSchema,
  user: User & { accountId: string },
) => {
  const funding = incomeCategoryAsSplits(
    data.transactionType,
    data.categoryId,
    data.amount,
    data.splits,
  );
  if ("refusal" in funding) throw new HttpError(funding.refusal, 400);
  const splits = normalizeSplits(data.transactionType, funding.splits ?? []);
  const hasSplits = splits.length > 0;

  if (hasSplits) {
    const refused = splitsRefusal(data.transactionType, splits, data.amount);
    if (refused) throw new HttpError(refused.message, 400);
    await assertSplitCategories(tx, user.accountId, splits);
  } else if (data.categoryId?.trim()) {
    await assertOwnedCategory(tx, user.accountId, data.categoryId);
  }
  const card = data.cardId?.trim()
    ? await assertOwnedCard(tx, user.accountId, data.cardId)
    : null;
  if (hasSplits && data.transactionType === TransactionType.INCOME) {
    assertIncomeCanFund(card);
  }

  const nextRunAt = new Date(data.nextRunAt);
  assertStartDate(nextRunAt);
  return tx.recurringTransaction.create({
    data: {
      name: data.name,
      description: data.description,
      amount: data.amount,
      categoryId:
        !hasSplits && data.categoryId && data.categoryId.trim() !== ""
          ? data.categoryId
          : null,
      cardId: data.cardId && data.cardId.trim() !== "" ? data.cardId : null,
      transactionType: data.transactionType,
      frequency: data.frequency,
      nextRunAt,
      anchorDay: nextRunAt.getUTCDate(),
      endAt: data.endAt ? new Date(data.endAt) : null,
      accountId: user.accountId,
      userId: user.id,
      ...(hasSplits && { splits: toSplitRows(splits) }),
    },
    include: recurringInclude,
  });
};

export const updateRecurringTransaction = async (
  tx: PrismaClientTx,
  id: string,
  data: UpdateRecurringTransactionSchema,
  user: User & { accountId: string },
) => {
  let current = await getOwnedRecurringTransaction(tx, id, user);
  // Older category merges left several legs on one category.
  if (combineSplits(current.splits).length < current.splits.length) {
    await combineRecurringSplits(tx, [id]);
    current = await getOwnedRecurringTransaction(tx, id, user);
  }
  // "No category" drops the template's splits along with its category.
  const clearsCategory = data.categoryId?.trim() === "";
  // A template has no budget of its own, so the budget rules never apply.
  const plan = planTransactionUpdate(
    {
      ...current,
      budgetId: "",
      splits: clearsCategory ? [] : current.splits,
    },
    {
      amount: data.amount,
      categoryId: data.categoryId,
      cardId: data.cardId,
      transactionType: data.transactionType,
      splits: data.splits,
    },
  );
  if ("refusal" in plan) throw new HttpError(plan.refusal, 400);
  const { newSplits, clearsSplits, categoryToCheck, finalCardId } = plan;

  if (newSplits) {
    await assertSplitCategories(tx, user.accountId, newSplits);
  }
  if (categoryToCheck) {
    await assertOwnedCategory(tx, user.accountId, categoryToCheck);
  }
  // Pausing or renaming must still work once the card is gone.
  const checksCard =
    !!data.cardId?.trim() ||
    (plan.fundsAfterUpdate &&
      (!!newSplits ||
        data.cardId !== undefined ||
        data.transactionType !== undefined));
  if (checksCard) {
    const card = finalCardId?.trim()
      ? await assertOwnedCard(tx, user.accountId, finalCardId)
      : null;
    if (plan.fundsAfterUpdate) assertIncomeCanFund(card);
  }

  const nextRunAt = data.nextRunAt ? new Date(data.nextRunAt) : undefined;
  const movesDate =
    !!nextRunAt && toUTCDay(nextRunAt) !== toUTCDay(current.nextRunAt);
  // An older schedule keeps its date; only a new one is checked.
  if (movesDate) assertStartDate(nextRunAt);

  return tx.recurringTransaction.update({
    where: { id },
    data: {
      name: data.name,
      description: data.description,
      amount: data.amount,
      categoryId:
        newSplits || data.splits
          ? null
          : data.categoryId !== undefined
            ? data.categoryId.trim() !== ""
              ? data.categoryId
              : null
            : undefined,
      cardId:
        data.cardId !== undefined
          ? data.cardId.trim() !== ""
            ? data.cardId
            : null
          : undefined,
      transactionType: data.transactionType,
      frequency: data.frequency,
      nextRunAt,
      anchorDay: movesDate ? nextRunAt.getUTCDate() : undefined,
      endAt:
        data.endAt !== undefined
          ? data.endAt
            ? new Date(data.endAt)
            : null
          : undefined,
      paused: data.paused,
      ...((!!newSplits || clearsSplits || clearsCategory) && {
        splits: { deleteMany: {}, ...(newSplits && toSplitRows(newSplits)) },
      }),
    },
    include: recurringInclude,
  });
};

export const deleteRecurringTransaction = async (
  tx: PrismaClientTx,
  id: string,
  user: User & { accountId: string },
) => {
  await getOwnedRecurringTransaction(tx, id, user);

  return tx.recurringTransaction.update({
    where: { id },
    data: { deleted: new Date() },
  });
};

/**
 * Posts every due occurrence for a single template, advancing `nextRunAt` as
 * it goes so a crash or concurrent run mid-loop can't double-post — each
 * successful post persists the pointer past that occurrence before moving to
 * the next one. Stops (without erroring) at the first occurrence with no
 * covering ACTIVE budget, leaving `nextRunAt` parked there — the "needs a
 * budget" hold — so the very next run retries it once a budget exists.
 *
 * Safe to call twice for the same template/now: the pointer guard means a
 * repeat call finds nothing new to post (see `computeDueOccurrences`), and
 * the `(recurringTransactionId, occurredAt)` unique index is a backstop in
 * case two runs somehow race before either persists its pointer update.
 */
export const postDueOccurrencesForTemplate = async (
  tx: PrismaClientTx,
  template: PostableTemplate,
  activeBudgets: BudgetWindow[],
  now: Date,
  limit: number,
): Promise<{
  posted: number;
  heldAt: Date | null;
  notifications: NotificationTarget[];
}> => {
  const notifications: NotificationTarget[] = [];
  if (template.paused || template.deleted) {
    return { posted: 0, heldAt: null, notifications };
  }

  const { occurrences, nextRunAt: finalPointer } = computeDueOccurrences(
    template,
    now,
    limit,
  );
  if (occurrences.length === 0) {
    if (finalPointer === null) {
      // Past its end date: pause it so it stops taking up batch slots.
      await tx.recurringTransaction.update({
        where: { id: template.id },
        data: { paused: true },
      });
    }
    return { posted: 0, heldAt: null, notifications };
  }

  const templateBudgetId = getTemplateBudgetId(template);
  const anchorDay = getAnchorDay(template);

  let posted = 0;

  for (let i = 0; i < occurrences.length; i++) {
    const occurrenceDate = occurrences[i]!;
    const budget = findBudgetForOccurrence(
      occurrenceDate,
      activeBudgets,
      templateBudgetId,
    );

    if (!budget) {
      // Hold: no budget covers this occurrence yet. Park the pointer here —
      // don't touch later (also-due) occurrences until this one clears.
      // The post before this one already moved the pointer here.
      return { posted, heldAt: occurrenceDate, notifications };
    }

    // Idempotency backstop: skip if this exact occurrence was already
    // posted (the unique index would reject a duplicate create anyway).
    const alreadyPosted = await tx.transaction.findFirst({
      where: {
        recurringTransactionId: template.id,
        occurredAt: occurrenceDate,
      },
      select: { id: true },
    });

    if (!alreadyPosted) {
      const card = template.cardId
        ? await resolveBudgetCard(tx, template.cardId, budget.id)
        : null;
      const { categoryId, splits } = categorizeOccurrence(
        template,
        budget.id,
        !!card?.cardType && isDebitCard({ cardType: card.cardType }),
      );
      await tx.transaction.create({
        data: {
          name: template.name,
          description: template.description,
          amount: template.amount,
          budgetId: budget.id,
          categoryId,
          cardId: card?.cardId ?? null,
          accountId: template.accountId,
          userId: template.userId,
          transactionType: template.transactionType,
          occurredAt: occurrenceDate,
          recurringTransactionId: template.id,
          ...(splits.length > 0 && {
            splits: { createMany: { data: splits } },
          }),
        },
      });

      // Trigger (c) — see lib/utils/notifications.ts. Fired only on an
      // actual new post (not the idempotency-backstop skip above), scoped to
      // the template's owner rather than every account member.
      notifications.push(
        ...(await notifyRecurringPosted(
          tx,
          template.accountId,
          template.userId,
          evaluateRecurringPosted({
            recurringTransactionId: template.id,
            name: template.name,
            amount: template.amount,
            occurredAt: occurrenceDate,
          }),
        )),
      );
    }
    posted++;

    const isLast = i === occurrences.length - 1;
    const nextPointer = isLast ? finalPointer : occurrences[i + 1]!;

    await tx.recurringTransaction.update({
      where: { id: template.id },
      data:
        nextPointer === null
          ? { nextRunAt: occurrenceDate, paused: true } // schedule exhausted
          : { nextRunAt: nextPointer, anchorDay },
    });
  }

  return { posted, heldAt: null, notifications };
};

export interface RecurringPostingSummary {
  templateId: string;
  posted: number;
  heldAt: Date | null;
}

// A batch must fit one transaction, and a run must leave time for other accounts.
const POSTS_PER_BATCH = 25;
const TEMPLATES_PER_BATCH = 100;
const BATCHES_PER_RUN = 20;
const RUN_BUDGET_MS = 10_000;

/** One transaction's worth of posting. `full` means more may still be due. */
const postBatch = async (
  tx: PrismaClientTx,
  accountId: string,
  now: Date,
  heldIds: string[],
) => {
  const summaries: RecurringPostingSummary[] = [];
  const notifications: NotificationTarget[] = [];
  let left = POSTS_PER_BATCH;

  const account = await getAccountEntitlements(tx, accountId);
  if (!isPremium(account)) return { summaries, notifications, full: false };
  await lockAccountCards(tx, accountId);

  const templates = await tx.recurringTransaction.findMany({
    where: {
      accountId,
      deleted: null,
      paused: false,
      nextRunAt: { lte: now },
      id: { notIn: heldIds },
    },
    include: postingInclude,
    take: TEMPLATES_PER_BATCH,
    // Most recent first, so a template with a long backlog can't starve the rest.
    orderBy: { nextRunAt: "desc" },
  });

  const activeBudgets: BudgetWindow[] = await tx.budget.findMany({
    where: { accountId, deleted: null, status: "ACTIVE" },
    select: { id: true, status: true, startAt: true, endAt: true },
  });

  for (const template of templates) {
    if (left === 0) break;
    const { notifications: created, ...result } =
      await postDueOccurrencesForTemplate(
        tx,
        template,
        activeBudgets,
        now,
        left,
      );
    left -= result.posted;
    notifications.push(...created);
    summaries.push({ templateId: template.id, ...result });
  }
  return {
    summaries,
    notifications,
    full: left === 0 || templates.length === TEMPLATES_PER_BATCH,
  };
};

/**
 * Posts due, unpaused templates for a single account, a batch per transaction
 * so a long backlog makes progress instead of timing out. Anything past the
 * run's cap stays due for the next run. A failed batch ends the run and comes
 * back as `error` beside what the earlier batches posted.
 *
 * Premium-gated: recurring transactions are a Premium feature end to end, so a
 * downgraded account's existing templates stop auto-posting (they stay visible,
 * view-only, per `canCreateRecurring`) until the account is premium again. Used
 * by both the lazy on-login catch-up and the cron job (looping accounts).
 */
export const postDueRecurringTransactionsForAccount = async (
  db: PrismaClient,
  accountId: string,
  now: Date = new Date(),
): Promise<{ summaries: RecurringPostingSummary[]; error?: Error }> => {
  const summaries: RecurringPostingSummary[] = [];
  const startedAt = Date.now();
  for (let batch = 0; batch < BATCHES_PER_RUN; batch++) {
    if (Date.now() - startedAt > RUN_BUDGET_MS) break;
    const heldIds = summaries.filter((s) => s.heldAt).map((s) => s.templateId);
    try {
      const result = await db.$transaction(
        (tx) => postBatch(tx, accountId, now, heldIds),
        { timeout: 15_000 },
      );
      summaries.push(...result.summaries);
      await pushNotifications(db, accountId, result.notifications);
      if (!result.full) break;
    } catch (error) {
      return {
        summaries,
        error: error instanceof Error ? error : new Error(String(error)),
      };
    }
  }
  return { summaries };
};
