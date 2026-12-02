import type { BudgetWithRelations } from "@/lib/types/budget";

/**
 * First stored date that counts as scheduled: UTC midnight of the user's local
 * tomorrow. Picked dates are saved as UTC midnight of that calendar day, so
 * anything on or past this cutoff is dated after today.
 */
export const getScheduledCutoff = (now: Date = new Date()): Date =>
  new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + 1));

/** Stored `occurredAt` for the calendar day `localDate` ("YYYY-MM-DD"); the UTC day when absent. */
export const toStoredDate = (localDate?: string): Date =>
  new Date(localDate ?? new Date().toISOString().slice(0, 10));

/** Dated after today. Rows without an `occurredAt` are never scheduled. */
export const isScheduled = (
  transaction: { occurredAt?: string | Date | null },
  cutoff: Date,
): boolean =>
  !!transaction.occurredAt && new Date(transaction.occurredAt) >= cutoff;

/** The budget as if its scheduled transactions had not been added yet. */
export const withoutScheduled = (
  budget: BudgetWithRelations,
  cutoff: Date,
): BudgetWithRelations => {
  const notScheduled = (transaction: { occurredAt?: string | Date | null }) =>
    !isScheduled(transaction, cutoff);
  return {
    ...budget,
    transactions: budget.transactions.filter(notScheduled),
    categories: budget.categories.map((category) => ({
      ...category,
      transactions: category.transactions.filter(notScheduled),
      transactionSplits: category.transactionSplits?.filter((split) =>
        notScheduled(split.transaction),
      ),
    })),
  };
};

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/** Reads the `scheduledBefore` query param (an ISO cutoff); null when absent or invalid. */
export const parseScheduledBefore = (value: string | null): Date | null => {
  if (!value || !ISO_DATE_TIME.test(value)) return null;
  const cutoff = new Date(value);
  return Number.isNaN(cutoff.getTime()) ? null : cutoff;
};

/** Prisma transaction `where` fragment that leaves out rows on or after `cutoff`. */
export const notScheduledWhere = (cutoff: Date | null) =>
  cutoff
    ? {
        // Wrapped in AND so an OR added beside it can't silently replace this one.
        AND: [{ OR: [{ occurredAt: null }, { occurredAt: { lt: cutoff } }] }],
      }
    : {};
