import { CardType, TransactionType } from "@prisma/client";
import { roundToCents } from "@/lib/utils";

/**
 * Minimal transaction shape needed for spending/income calculations.
 * Compatible structurally with Prisma `Transaction` and the serialized
 * shapes returned by the API.
 */
export interface SpendingTransaction {
  id?: string;
  transactionType: TransactionType;
  amount: number;
  cardId?: string | null;
  createdAt?: string | Date;
  occurredAt?: string | Date | null;
  categoryId?: string | null;
  splits?: unknown[] | null;
}

/** Name and filter id for spending that has no category. */
export const UNCATEGORIZED_LABEL = "Uncategorized";
export const UNCATEGORIZED_ID = "uncategorized";

/**
 * A single category's share of a split parent transaction (see
 * `TransactionSplit` in the Prisma schema). The parent transaction carries
 * `categoryId = null` and the sign-determining `transactionType`/date; the
 * split only carries its own portion of the amount.
 */
export interface SpendingSplit {
  amount: number;
  transaction: SpendingTransaction;
}

/**
 * An inclusive date range. Pass `null` anywhere a window is accepted to mean
 * "no bound" (count everything).
 */
export interface DateWindow {
  start: Date;
  end: Date;
}

export interface SpendingCategory {
  transactions?: SpendingTransaction[] | null;
  transactionSplits?: SpendingSplit[] | null;
}

export interface IncomeBudget {
  cards?: Array<{ id: string; cardType: CardType }> | null;
  transactions?: SpendingTransaction[] | null;
}

export interface SpendingBudget {
  categories?: SpendingCategory[] | null;
  /** The budget's own rows; only its uncategorized purchases and returns are spending. */
  transactions?: SpendingTransaction[] | null;
}

/**
 * Net spending contribution of a single transaction:
 * - INCOME and CARD_PAYMENT are not spending (0)
 * - RETURN reduces spending (refund received, so negative)
 * - everything else is a purchase (positive)
 */
export const getTransactionSpending = (
  transaction: SpendingTransaction,
): number => {
  if (
    transaction.transactionType === TransactionType.INCOME ||
    transaction.transactionType === TransactionType.CARD_PAYMENT
  ) {
    return 0;
  }
  if (transaction.transactionType === TransactionType.RETURN) {
    return -transaction.amount;
  }
  return transaction.amount;
};

/**
 * Net spending contribution of a single transaction split: applies the
 * *parent* transaction's type sign to the split's own amount.
 * - INCOME parents are 0: their splits fund a category (see
 *   `calculateCategoryFundingInWindow`). CARD_PAYMENT parents can't be split.
 * - RETURN reduces spending (refund received, so negative).
 * - everything else (REGULAR) is a purchase (positive).
 */
export const getSplitSpending = (split: SpendingSplit): number => {
  if (
    split.transaction.transactionType === TransactionType.INCOME ||
    split.transaction.transactionType === TransactionType.CARD_PAYMENT
  ) {
    return 0;
  }
  if (split.transaction.transactionType === TransactionType.RETURN) {
    return -split.amount;
  }
  return split.amount;
};

/** Sum spending across a list of transactions. */
export const sumTransactionSpending = (
  transactions?: SpendingTransaction[] | null,
): number =>
  (transactions ?? []).reduce(
    (sum, transaction) => sum + getTransactionSpending(transaction),
    0,
  );

/**
 * Effective date of a transaction for time-window filtering: the date it
 * occurred if recorded, otherwise the date it was created.
 */
export const getTransactionDate = (
  transaction: Pick<SpendingTransaction, "occurredAt" | "createdAt">,
): Date => new Date(transaction.occurredAt ?? transaction.createdAt ?? 0);

/**
 * Whether a transaction falls within a date window. A `null` window means
 * "no bound" — every transaction is included.
 */
export const isWithinWindow = (
  transaction: SpendingTransaction,
  window: DateWindow | null,
): boolean => {
  if (!window) return true;
  const date = getTransactionDate(transaction);
  return date >= window.start && date <= window.end;
};

/** Total spending within a single category, limited to a date window. */
export const calculateCategorySpentInWindow = (
  category: SpendingCategory,
  window: DateWindow | null,
): number => {
  const plainSpending = (category.transactions ?? []).reduce(
    (sum, transaction) =>
      isWithinWindow(transaction, window)
        ? sum + getTransactionSpending(transaction)
        : sum,
    0,
  );

  // Split legs are windowed by their *parent* transaction's date, since the
  // split itself carries no date of its own.
  const splitSpending = (category.transactionSplits ?? []).reduce(
    (sum, split) =>
      isWithinWindow(split.transaction, window)
        ? sum + getSplitSpending(split)
        : sum,
    0,
  );

  return plainSpending + splitSpending;
};

/** A purchase or return that isn't in any category, directly or through splits. */
export const isUncategorizedSpending = (
  transaction: SpendingTransaction,
): boolean =>
  !transaction.categoryId &&
  !transaction.splits?.length &&
  (transaction.transactionType === TransactionType.REGULAR ||
    transaction.transactionType === TransactionType.RETURN);

/** A budget's spending that isn't in any category, limited to a window. */
export const calculateUncategorizedSpentInWindow = (
  budget: Pick<SpendingBudget, "transactions">,
  window: DateWindow | null,
): number =>
  calculateCategorySpentInWindow(
    {
      transactions: (budget.transactions ?? []).filter(isUncategorizedSpending),
    },
    window,
  );

/** Total spending of a budget, categorized or not, limited to a window. */
export const calculateBudgetSpentInWindow = (
  budget: SpendingBudget,
  window: DateWindow | null,
): number =>
  (budget.categories ?? []).reduce(
    (sum, category) => sum + calculateCategorySpentInWindow(category, window),
    calculateUncategorizedSpentInWindow(budget, window),
  );

/**
 * Total income for a budget within a date window: the sum of INCOME
 * transactions on a debit (or business debit) card whose date falls in range.
 */
export const calculateTotalIncomeInWindow = (
  budget: IncomeBudget,
  window: DateWindow | null,
): number => {
  const debitCardIds = new Set(
    (budget.cards ?? [])
      .filter(
        (card) =>
          card.cardType === CardType.DEBIT ||
          card.cardType === CardType.BUSINESS_DEBIT,
      )
      .map((card) => card.id),
  );

  return (budget.transactions ?? []).reduce((sum, transaction) => {
    if (
      transaction.transactionType === TransactionType.INCOME &&
      transaction.cardId &&
      debitCardIds.has(transaction.cardId) &&
      isWithinWindow(transaction, window)
    ) {
      return sum + transaction.amount;
    }
    return sum;
  }, 0);
};

/** Income tagged to a category within a window: its share of each income split into it. */
export const calculateCategoryFundingInWindow = (
  category: Pick<SpendingCategory, "transactionSplits">,
  window: DateWindow | null,
): number =>
  roundToCents(
    (category.transactionSplits ?? []).reduce(
      (sum, split) =>
        split.transaction.transactionType === TransactionType.INCOME &&
        isWithinWindow(split.transaction, window)
          ? sum + split.amount
          : sum,
      0,
    ),
  );

/** Income tagged to a category (all time). */
export const calculateCategoryFunding = (
  category: Pick<SpendingCategory, "transactionSplits">,
): number => calculateCategoryFundingInWindow(category, null);

export type PlannedCategory = Pick<SpendingCategory, "transactionSplits"> & {
  allocatedAmount?: number | null;
  /** Set by the categories endpoint, which doesn't send splits. */
  fundedAmount?: number;
};

/** What a category is planned to get: its allocation plus income tagged to it. */
export const calculateCategoryPlanned = (category: PlannedCategory): number =>
  roundToCents(
    (category.allocatedAmount ?? 0) +
      (category.fundedAmount ?? calculateCategoryFunding(category)),
  );

/** What a category has to spend: its plan, what carried in, and income tagged to it. */
export const calculateCategoryAvailable = (
  category: PlannedCategory & { carry?: number },
): number =>
  roundToCents(calculateCategoryPlanned(category) + (category.carry ?? 0));

/** Total spending within a single category (all time). */
export const calculateCategorySpent = (category: SpendingCategory): number =>
  calculateCategorySpentInWindow(category, null);

/** Total spending of a budget, categorized or not (all time). */
export const calculateBudgetSpent = (budget: SpendingBudget): number =>
  calculateBudgetSpentInWindow(budget, null);

/**
 * Total income for a budget (all time): the sum of INCOME transactions that
 * sit on a debit (or business debit) card.
 */
export const calculateTotalIncome = (budget: IncomeBudget): number =>
  calculateTotalIncomeInWindow(budget, null);

/** Spending percentage (spent / income * 100), guarding divide-by-zero. */
export const calculateSpendingPercentage = (
  spent: number,
  income: number,
): number => (income > 0 ? (spent / income) * 100 : 0);

export type CategoryStatus = "open" | "full" | "over";

/** A category's spending against what it can spend (planned plus carry); $0 of $0 is open, not full. */
export const getCategoryStatus = (
  spent: number,
  available: number,
): CategoryStatus => {
  const remaining = roundToCents(available - spent);
  if (remaining < 0) return "over";
  return remaining === 0 && spent > 0 ? "full" : "open";
};

/**
 * Flatten every spending transaction across one or more budgets, including
 * uncategorized ones and each split parent transaction exactly once. Split parents carry
 * `categoryId = null` so they never appear in a category's own
 * `transactions` list — they're only reachable via
 * `category.transactionSplits[].transaction`, and since a single parent can
 * span multiple categories (and thus appear once per category it splits
 * into), we dedupe by `id` when present. Transactions without an `id`
 * (legacy callers that don't pass one) pass through unconditionally.
 */
export const flattenBudgetTransactions = (
  budgets: SpendingBudget[],
): SpendingTransaction[] => {
  const seenIds = new Set<string>();
  const result: SpendingTransaction[] = [];

  const addTransaction = (transaction: SpendingTransaction) => {
    if (transaction.id !== undefined) {
      if (seenIds.has(transaction.id)) return;
      seenIds.add(transaction.id);
    }
    result.push(transaction);
  };

  for (const budget of budgets) {
    for (const category of budget.categories ?? []) {
      for (const transaction of category.transactions ?? []) {
        addTransaction(transaction);
      }
      for (const split of category.transactionSplits ?? []) {
        if (split.transaction.transactionType === TransactionType.INCOME) {
          continue;
        }
        addTransaction(split.transaction);
      }
    }
    for (const transaction of budget.transactions ?? []) {
      if (isUncategorizedSpending(transaction)) addTransaction(transaction);
    }
  }

  return result;
};

export interface DailySpendingPoint {
  /** Short weekday label for the x-axis, e.g. "Mon". */
  day: string;
  /** Full weekday label used in the tooltip, e.g. "Monday". */
  date: string;
  /** Average spending for that weekday across the transaction date range. */
  spending: number;
}

// Weekday order (Monday-first) paired with the `Date.getDay()` index it maps to.
const WEEKDAYS: Array<{ short: string; full: string; dayIndex: number }> = [
  { short: "Mon", full: "Monday", dayIndex: 1 },
  { short: "Tue", full: "Tuesday", dayIndex: 2 },
  { short: "Wed", full: "Wednesday", dayIndex: 3 },
  { short: "Thu", full: "Thursday", dayIndex: 4 },
  { short: "Fri", full: "Friday", dayIndex: 5 },
  { short: "Sat", full: "Saturday", dayIndex: 6 },
  { short: "Sun", full: "Sunday", dayIndex: 0 },
];

const startOfDay = (date: Date): Date => {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
};

/**
 * Average spending per weekday (Monday-first), shaped for the daily-spending
 * trend charts. For each weekday the total spending is divided by the number of
 * calendar occurrences of that weekday within the transactions' date range, so
 * weekdays with no spending still pull the average down.
 */
export const calculateAverageSpendingByWeekday = (
  transactions: SpendingTransaction[],
): DailySpendingPoint[] => {
  const totals = new Array(7).fill(0) as number[];
  const occurrences = new Array(7).fill(0) as number[];

  let minDate: Date | null = null;
  let maxDate: Date | null = null;

  for (const transaction of transactions) {
    const transactionDate = startOfDay(getTransactionDate(transaction));
    const dayIndex = transactionDate.getDay();
    totals[dayIndex] =
      (totals[dayIndex] ?? 0) + getTransactionSpending(transaction);

    if (!minDate || transactionDate < minDate) minDate = transactionDate;
    if (!maxDate || transactionDate > maxDate) maxDate = transactionDate;
  }

  // Count how many times each weekday occurs across the data's date range so we
  // average over every such day, not just the days that had transactions.
  if (minDate && maxDate) {
    for (
      const cursor = new Date(minDate);
      cursor <= maxDate;
      cursor.setDate(cursor.getDate() + 1)
    ) {
      const dayIndex = cursor.getDay();
      occurrences[dayIndex] = (occurrences[dayIndex] ?? 0) + 1;
    }
  }

  return WEEKDAYS.map(({ short, full, dayIndex }) => {
    const count = occurrences[dayIndex] ?? 0;
    const average = count > 0 ? (totals[dayIndex] ?? 0) / count : 0;
    return {
      day: short,
      date: full,
      spending: roundToCents(average),
    };
  });
};
