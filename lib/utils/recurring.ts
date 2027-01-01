import {
  TransactionType,
  type BudgetStatus,
  type PeriodType,
} from "@prisma/client";
import { roundToCents } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Pure, framework-agnostic date math for the recurring-transactions posting
// engine. Nothing here touches Prisma or the network — see
// `lib/api-services/recurring.ts` for the DB-backed posting job that calls
// into these helpers inside a `prisma.$transaction`.
// ---------------------------------------------------------------------------

/** Minimal shape of a recurring template needed for the date math below. */
export interface RecurringSchedule {
  frequency: PeriodType;
  nextRunAt: Date;
  endAt?: Date | null;
  /** Day of month the schedule was set for; null on older templates. */
  anchorDay?: number | null;
}

const daysInUTCMonth = (date: Date): number =>
  new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();

/**
 * The day of month a schedule keeps to. The stored anchor holds only while
 * `nextRunAt` still sits on it (or on a shorter month's last day).
 */
export const getAnchorDay = ({
  nextRunAt,
  anchorDay,
}: Pick<RecurringSchedule, "nextRunAt" | "anchorDay">): number =>
  anchorDay &&
  Math.min(anchorDay, daysInUTCMonth(nextRunAt)) === nextRunAt.getUTCDate()
    ? anchorDay
    : nextRunAt.getUTCDate();

/**
 * Adds one period to `date` for the given frequency, using UTC field math so
 * the result is stable regardless of the host timezone (no DST skew).
 * Month-based periods land on `anchorDay`, or the month's last day if shorter.
 * `ONE_TIME` has no next occurrence — callers must never advance past a
 * ONE_TIME template's single firing (see `computeDueOccurrences`, which
 * never calls this for `ONE_TIME`).
 */
export const addPeriod = (
  date: Date,
  period: PeriodType,
  anchorDay: number = date.getUTCDate(),
): Date => {
  const next = new Date(date.getTime());
  const addMonths = (months: number): Date => {
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + months);
    next.setUTCDate(Math.min(anchorDay, daysInUTCMonth(next)));
    return next;
  };
  switch (period) {
    case "DAILY":
      next.setUTCDate(next.getUTCDate() + 1);
      return next;
    case "WEEKLY":
      next.setUTCDate(next.getUTCDate() + 7);
      return next;
    case "MONTHLY":
      return addMonths(1);
    case "QUARTERLY":
      return addMonths(3);
    case "YEARLY":
      return addMonths(12);
    case "ONE_TIME":
      throw new Error("ONE_TIME schedules have no next occurrence");
  }
};

export interface DueOccurrencesResult {
  /** Every occurrence date due to post, oldest first, catching up on any
   * periods missed since the schedule was last run. */
  occurrences: Date[];
  /**
   * Where `nextRunAt` should be advanced to after posting every occurrence
   * above; still due when `limit` cut the catch-up short. `null` means the schedule is exhausted — either a `ONE_TIME`
   * template just fired, or `endAt` has been passed — and the template
   * should be paused rather than rescheduled.
   */
  nextRunAt: Date | null;
}

/**
 * Computes every occurrence due between a template's stored `nextRunAt` and
 * `now` (inclusive), capped at `endAt` when set, plus the pointer `nextRunAt`
 * should advance to afterward.
 *
 * This is the whole idempotency contract for the posting engine: calling it
 * twice with the same `nextRunAt` and `now` always returns the same
 * occurrences, and once the caller persists the returned `nextRunAt` back
 * onto the template, a repeat call (e.g. a retried cron run) with the
 * now-advanced `nextRunAt` returns an empty `occurrences` list. No separate
 * "already posted" ledger is needed — the pointer IS the guard (the caller
 * additionally gets a uniqueness safeguard for free via the
 * `(recurringTransactionId, occurredAt)` unique index, in case two runs
 * somehow race before either persists its pointer update).
 *
 * `ONE_TIME` fires once (if due) and then reports `nextRunAt: null`.
 *
 * `limit` caps how many occurrences one call returns; the rest stay due.
 */
export const computeDueOccurrences = (
  schedule: RecurringSchedule,
  now: Date,
  limit = Infinity,
): DueOccurrencesResult => {
  const occurrences: Date[] = [];
  const anchorDay = getAnchorDay(schedule);
  let cursor: Date | null = schedule.nextRunAt;

  while (
    cursor !== null &&
    occurrences.length < limit &&
    cursor.getTime() <= now.getTime()
  ) {
    if (schedule.endAt && cursor.getTime() > schedule.endAt.getTime()) {
      cursor = null;
      break;
    }

    occurrences.push(cursor);
    cursor =
      schedule.frequency === "ONE_TIME"
        ? null
        : addPeriod(cursor, schedule.frequency, anchorDay);
  }

  // The pointer may have advanced past `endAt` without ever being <= `now`
  // (e.g. the last catch-up occurrence lands exactly on `endAt`, so the
  // period after it is already out of range) — cap it here too so a
  // schedule never lingers with a pointer that can never fire again.
  if (
    cursor !== null &&
    schedule.endAt &&
    cursor.getTime() > schedule.endAt.getTime()
  ) {
    cursor = null;
  }

  return { occurrences, nextRunAt: cursor };
};

/** Why a schedule can't start on this date, or null when it can. */
export const startDateRefusal = (date: Date, now: Date): string | null => {
  const earliest = new Date(now.getTime());
  earliest.setUTCFullYear(earliest.getUTCFullYear() - 1);
  earliest.setUTCHours(0, 0, 0, 0);
  return date.getTime() < earliest.getTime()
    ? "A recurring transaction can start at most one year ago"
    : null;
};

/**
 * Previews up to `count` upcoming occurrence dates from a template's current
 * `nextRunAt`, without mutating anything — used by the management UI to show
 * "next 3 occurrences" style copy. Stops early at `endAt` when set.
 */
export const previewUpcomingOccurrences = (
  schedule: RecurringSchedule,
  count: number,
): Date[] => {
  if (
    schedule.endAt &&
    schedule.nextRunAt.getTime() > schedule.endAt.getTime()
  ) {
    return [];
  }

  if (schedule.frequency === "ONE_TIME") {
    return [schedule.nextRunAt];
  }

  const dates: Date[] = [];
  const anchorDay = getAnchorDay(schedule);
  let cursor = schedule.nextRunAt;
  while (dates.length < count) {
    if (schedule.endAt && cursor.getTime() > schedule.endAt.getTime()) break;
    dates.push(cursor);
    cursor = addPeriod(cursor, schedule.frequency, anchorDay);
  }
  return dates;
};

/** Minimal shape of a budget needed to resolve which one an occurrence lands in. */
export interface BudgetWindow {
  id: string;
  status: BudgetStatus;
  startAt: Date;
  endAt: Date | null;
}

/**
 * Finds the ACTIVE budget an occurrence posts into, or `null` if none covers
 * it — the "needs a budget" hold case. The event that owns the template's
 * category wins while its range covers the date; then an open-ended
 * (continuous) budget, which covers every date. Otherwise the budget whose
 * `[startAt, endAt]` range contains the date; on overlap the latest `startAt`
 * wins, matching "the current period" intent.
 */
export const findBudgetForOccurrence = <B extends BudgetWindow>(
  occurrenceDate: Date,
  budgets: readonly B[],
  categoryBudgetId?: string | null,
): B | null => {
  const active = budgets.filter((b) => b.status === "ACTIVE");
  const covers = (b: B) =>
    b.endAt !== null &&
    b.startAt.getTime() <= occurrenceDate.getTime() &&
    occurrenceDate.getTime() <= b.endAt.getTime();

  const categoryEvent = active.find((b) => b.id === categoryBudgetId);
  if (categoryEvent && covers(categoryEvent)) return categoryEvent;

  const openEnded = active.find((b) => b.endAt === null);
  if (openEnded) return openEnded;

  const candidates = active.filter(covers);
  if (candidates.length === 0) return null;

  return candidates.reduce((latest, candidate) =>
    candidate.startAt.getTime() > latest.startAt.getTime() ? candidate : latest,
  );
};

interface TemplateCategory {
  id: string;
  budgetId: string | null;
  deleted: Date | null;
}

/** The parts of a template that decide which categories an occurrence lands in. */
export interface CategorizedTemplate {
  transactionType: TransactionType;
  amount: number;
  category: TemplateCategory | null;
  splits: { amount: number; note: string | null; category: TemplateCategory }[];
}

/** The budget a template's categories sit in, if it has any. */
export const getTemplateBudgetId = (template: {
  category: { budgetId: string | null } | null;
  splits: { category: { budgetId: string | null } }[];
}): string | null =>
  template.category?.budgetId ?? template.splits[0]?.category.budgetId ?? null;

/**
 * The category or splits an occurrence posts with in `budgetId`. A category
 * that was deleted or sits in another budget can't take it: a purchase then
 * posts uncategorized, and that part of an income stays in Ready to assign.
 */
export const categorizeOccurrence = (
  template: CategorizedTemplate,
  budgetId: string,
  onDebitCard: boolean,
): {
  categoryId: string | null;
  splits: { categoryId: string; amount: number; note: string | null }[];
} => {
  const isUsable = (category: TemplateCategory) =>
    !category.deleted && category.budgetId === budgetId;
  const toSplits = (legs: CategorizedTemplate["splits"]) =>
    legs.map(({ amount, note, category }) => ({
      categoryId: category.id,
      amount,
      note,
    }));
  const { category, splits } = template;

  if (template.transactionType === TransactionType.INCOME) {
    // Templates saved before income could fund categories hold a plain category.
    const amount = roundToCents(template.amount);
    const legs =
      splits.length === 0 && category && amount > 0
        ? [{ amount, note: null, category }]
        : splits;
    return {
      categoryId: null,
      splits: onDebitCard
        ? toSplits(legs.filter((leg) => isUsable(leg.category)))
        : [],
    };
  }

  if (splits.length > 0) {
    return {
      categoryId: null,
      splits: splits.every((leg) => isUsable(leg.category))
        ? toSplits(splits)
        : [],
    };
  }
  return {
    categoryId: category && isUsable(category) ? category.id : null,
    splits: [],
  };
};
