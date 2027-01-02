import { describe, expect, it } from "vitest";
import {
  addPeriod,
  categorizeOccurrence,
  computeDueOccurrences,
  findBudgetForOccurrence,
  previewUpcomingOccurrences,
  startDateRefusal,
  type BudgetWindow,
} from "@/lib/utils/recurring";

const d = (iso: string): Date => new Date(iso);

describe("addPeriod", () => {
  it("adds a day for DAILY", () => {
    expect(addPeriod(d("2026-01-01T00:00:00.000Z"), "DAILY")).toEqual(
      d("2026-01-02T00:00:00.000Z"),
    );
  });

  it("adds seven days for WEEKLY", () => {
    expect(addPeriod(d("2026-01-01T00:00:00.000Z"), "WEEKLY")).toEqual(
      d("2026-01-08T00:00:00.000Z"),
    );
  });

  it("adds a month for MONTHLY, rolling over year boundaries", () => {
    expect(addPeriod(d("2026-12-15T00:00:00.000Z"), "MONTHLY")).toEqual(
      d("2027-01-15T00:00:00.000Z"),
    );
  });

  it("adds three months for QUARTERLY", () => {
    expect(addPeriod(d("2026-01-31T00:00:00.000Z"), "QUARTERLY")).toEqual(
      d("2026-04-30T00:00:00.000Z"),
    );
  });

  it("lands on a short month's last day, then returns to the anchor day", () => {
    const feb = addPeriod(d("2026-01-31"), "MONTHLY", 31);
    expect(feb).toEqual(d("2026-02-28"));
    expect(addPeriod(feb, "MONTHLY", 31)).toEqual(d("2026-03-31"));
    expect(addPeriod(d("2027-02-28"), "YEARLY", 29)).toEqual(d("2028-02-29"));
  });

  it("adds a year for YEARLY", () => {
    expect(addPeriod(d("2026-03-10T00:00:00.000Z"), "YEARLY")).toEqual(
      d("2027-03-10T00:00:00.000Z"),
    );
  });

  it("throws for ONE_TIME", () => {
    expect(() =>
      addPeriod(d("2026-01-01T00:00:00.000Z"), "ONE_TIME"),
    ).toThrow();
  });
});

describe("computeDueOccurrences", () => {
  it("returns nothing when nextRunAt is still in the future", () => {
    const result = computeDueOccurrences(
      { frequency: "MONTHLY", nextRunAt: d("2026-12-01"), endAt: null },
      d("2026-06-01"),
    );
    expect(result.occurrences).toEqual([]);
    expect(result.nextRunAt).toEqual(d("2026-12-01"));
  });

  it("returns a single occurrence when exactly one period is due", () => {
    const result = computeDueOccurrences(
      { frequency: "MONTHLY", nextRunAt: d("2026-01-01"), endAt: null },
      d("2026-01-01"),
    );
    expect(result.occurrences).toEqual([d("2026-01-01")]);
    expect(result.nextRunAt).toEqual(d("2026-02-01"));
  });

  it("catches up on multiple missed periods", () => {
    const result = computeDueOccurrences(
      { frequency: "MONTHLY", nextRunAt: d("2026-01-01"), endAt: null },
      d("2026-04-15"),
    );
    expect(result.occurrences).toEqual([
      d("2026-01-01"),
      d("2026-02-01"),
      d("2026-03-01"),
      d("2026-04-01"),
    ]);
    expect(result.nextRunAt).toEqual(d("2026-05-01"));
  });

  it("is idempotent — re-running with the advanced pointer yields nothing new", () => {
    const now = d("2026-04-15");
    const first = computeDueOccurrences(
      { frequency: "MONTHLY", nextRunAt: d("2026-01-01"), endAt: null },
      now,
    );
    const second = computeDueOccurrences(
      { frequency: "MONTHLY", nextRunAt: first.nextRunAt!, endAt: null },
      now,
    );
    expect(second.occurrences).toEqual([]);
    expect(second.nextRunAt).toEqual(first.nextRunAt);
  });

  it("caps catch-up at endAt and exhausts the schedule", () => {
    const result = computeDueOccurrences(
      {
        frequency: "MONTHLY",
        nextRunAt: d("2026-01-01"),
        endAt: d("2026-02-15"),
      },
      d("2026-04-01"),
    );
    expect(result.occurrences).toEqual([d("2026-01-01"), d("2026-02-01")]);
    expect(result.nextRunAt).toBeNull();
  });

  it("does not include an occurrence landing after endAt", () => {
    const result = computeDueOccurrences(
      {
        frequency: "WEEKLY",
        nextRunAt: d("2026-01-01"),
        endAt: d("2026-01-01"),
      },
      d("2026-02-01"),
    );
    expect(result.occurrences).toEqual([d("2026-01-01")]);
    expect(result.nextRunAt).toBeNull();
  });

  it("fires ONE_TIME once when due and reports the schedule exhausted", () => {
    const result = computeDueOccurrences(
      { frequency: "ONE_TIME", nextRunAt: d("2026-01-01"), endAt: null },
      d("2026-03-01"),
    );
    expect(result.occurrences).toEqual([d("2026-01-01")]);
    expect(result.nextRunAt).toBeNull();
  });

  it("does not fire ONE_TIME before its date", () => {
    const result = computeDueOccurrences(
      { frequency: "ONE_TIME", nextRunAt: d("2026-06-01"), endAt: null },
      d("2026-01-01"),
    );
    expect(result.occurrences).toEqual([]);
    expect(result.nextRunAt).toEqual(d("2026-06-01"));
  });

  it("resumes a month-end schedule from its anchor day", () => {
    const result = computeDueOccurrences(
      {
        frequency: "MONTHLY",
        nextRunAt: d("2026-02-28"),
        endAt: null,
        anchorDay: 31,
      },
      d("2026-04-30"),
    );
    expect(result.occurrences).toEqual([
      d("2026-02-28"),
      d("2026-03-31"),
      d("2026-04-30"),
    ]);
    expect(result.nextRunAt).toEqual(d("2026-05-31"));
  });

  it("stops at the limit and leaves the rest due", () => {
    const schedule = { frequency: "DAILY" as const, endAt: null };
    const now = d("2026-01-05");
    const first = computeDueOccurrences(
      { ...schedule, nextRunAt: d("2026-01-01") },
      now,
      3,
    );
    expect(first.occurrences).toHaveLength(3);
    expect(first.nextRunAt).toEqual(d("2026-01-04"));
    const second = computeDueOccurrences(
      { ...schedule, nextRunAt: first.nextRunAt! },
      now,
      3,
    );
    expect(second.occurrences).toEqual([d("2026-01-04"), d("2026-01-05")]);
    expect(second.nextRunAt).toEqual(d("2026-01-06"));
  });

  it("ignores an anchor day the schedule has since moved off", () => {
    const result = computeDueOccurrences(
      {
        frequency: "MONTHLY",
        nextRunAt: d("2026-01-15"),
        endAt: null,
        anchorDay: 1,
      },
      d("2026-01-15"),
    );
    expect(result.nextRunAt).toEqual(d("2026-02-15"));
  });

  it("handles DAILY catch-up across many missed days", () => {
    const result = computeDueOccurrences(
      { frequency: "DAILY", nextRunAt: d("2026-01-01"), endAt: null },
      d("2026-01-05"),
    );
    expect(result.occurrences).toHaveLength(5);
    expect(result.nextRunAt).toEqual(d("2026-01-06"));
  });
});

describe("startDateRefusal", () => {
  it("allows a start up to one year back, whatever the time of day", () => {
    const now = d("2026-06-15T18:00:00.000Z");
    expect(startDateRefusal(d("2025-06-15"), now)).toBeNull();
    expect(startDateRefusal(d("2027-01-01"), now)).toBeNull();
    expect(startDateRefusal(d("2025-06-14"), now)).not.toBeNull();
  });
});

describe("previewUpcomingOccurrences", () => {
  it("returns the next N occurrences without mutating the schedule", () => {
    const schedule = {
      frequency: "MONTHLY" as const,
      nextRunAt: d("2026-01-01"),
      endAt: null,
    };
    const preview = previewUpcomingOccurrences(schedule, 3);
    expect(preview).toEqual([
      d("2026-01-01"),
      d("2026-02-01"),
      d("2026-03-01"),
    ]);
    // Unmutated.
    expect(schedule.nextRunAt).toEqual(d("2026-01-01"));
  });

  it("stops early at endAt", () => {
    const preview = previewUpcomingOccurrences(
      {
        frequency: "MONTHLY",
        nextRunAt: d("2026-01-01"),
        endAt: d("2026-02-15"),
      },
      5,
    );
    expect(preview).toEqual([d("2026-01-01"), d("2026-02-01")]);
  });

  it("returns empty when nextRunAt is already past endAt", () => {
    const preview = previewUpcomingOccurrences(
      {
        frequency: "MONTHLY",
        nextRunAt: d("2026-03-01"),
        endAt: d("2026-02-01"),
      },
      5,
    );
    expect(preview).toEqual([]);
  });

  it("returns a single date for ONE_TIME", () => {
    const preview = previewUpcomingOccurrences(
      { frequency: "ONE_TIME", nextRunAt: d("2026-01-01"), endAt: null },
      5,
    );
    expect(preview).toEqual([d("2026-01-01")]);
  });
});

describe("findBudgetForOccurrence", () => {
  const budget = (
    id: string,
    startAt: string,
    endAt: string,
    status: BudgetWindow["status"] = "ACTIVE",
  ): BudgetWindow => ({ id, startAt: d(startAt), endAt: d(endAt), status });

  it("finds the budget whose range contains the occurrence date", () => {
    const budgets = [
      budget("jan", "2026-01-01", "2026-01-31"),
      budget("feb", "2026-02-01", "2026-02-28"),
    ];
    expect(findBudgetForOccurrence(d("2026-02-15"), budgets)?.id).toBe("feb");
  });

  it("returns null when no active budget covers the date", () => {
    const budgets = [budget("jan", "2026-01-01", "2026-01-31")];
    expect(findBudgetForOccurrence(d("2026-03-01"), budgets)).toBeNull();
  });

  it("ignores non-ACTIVE budgets even if their range covers the date", () => {
    const budgets = [
      budget("archived", "2026-01-01", "2026-12-31", "ARCHIVED"),
    ];
    expect(findBudgetForOccurrence(d("2026-06-01"), budgets)).toBeNull();
  });

  it("picks the latest-starting budget when ranges overlap", () => {
    const budgets = [
      budget("old", "2026-01-01", "2026-12-31"),
      budget("new", "2026-06-01", "2026-12-31"),
    ];
    expect(findBudgetForOccurrence(d("2026-07-01"), budgets)?.id).toBe("new");
  });

  it("treats boundary dates as inclusive", () => {
    const budgets = [budget("jan", "2026-01-01", "2026-01-31")];
    expect(findBudgetForOccurrence(d("2026-01-01"), budgets)?.id).toBe("jan");
    expect(findBudgetForOccurrence(d("2026-01-31"), budgets)?.id).toBe("jan");
  });

  it("treats an open-ended budget as covering every date", () => {
    const budgets = [
      { ...budget("monthly", "2026-06-01", "2026-06-01"), endAt: null },
    ];
    expect(findBudgetForOccurrence(d("2026-01-15"), budgets)?.id).toBe(
      "monthly",
    );
    expect(findBudgetForOccurrence(d("2030-12-31"), budgets)?.id).toBe(
      "monthly",
    );
  });

  it("prefers the open-ended budget over a dated one covering the date", () => {
    const budgets = [
      { ...budget("monthly", "2026-01-01", "2026-01-01"), endAt: null },
      budget("trip", "2026-07-01", "2026-07-31"),
    ];
    expect(findBudgetForOccurrence(d("2026-07-10"), budgets)?.id).toBe(
      "monthly",
    );
  });

  describe("with the template's category in an event", () => {
    const budgets = [
      { ...budget("monthly", "2026-01-01", "2026-01-01"), endAt: null },
      budget("trip", "2026-07-01", "2026-07-31"),
    ];

    it("posts into that event while its range covers the date", () => {
      expect(
        findBudgetForOccurrence(d("2026-07-31"), budgets, "trip")?.id,
      ).toBe("trip");
    });

    it("falls back to the monthly budget outside the event's range", () => {
      expect(
        findBudgetForOccurrence(d("2026-08-01"), budgets, "trip")?.id,
      ).toBe("monthly");
    });

    it("ignores the event once it is no longer active", () => {
      const done = [
        budgets[0]!,
        { ...budgets[1]!, status: "COMPLETED" as const },
      ];
      expect(findBudgetForOccurrence(d("2026-07-10"), done, "trip")?.id).toBe(
        "monthly",
      );
    });
  });
});

describe("categorizeOccurrence", () => {
  const category = (
    id: string,
    budgetId = "monthly",
    deleted: Date | null = null,
  ) => ({ id, budgetId, deleted });
  const leg = (amount: number, legCategory: ReturnType<typeof category>) => ({
    amount,
    note: null,
    category: legCategory,
  });
  const gone = category("gone", "monthly", d("2026-01-01"));
  const elsewhere = category("elsewhere", "trip");

  const purchase = { transactionType: "REGULAR" as const, amount: 100 };
  const income = { transactionType: "INCOME" as const, amount: 100 };

  it("keeps a purchase's category only while the budget can use it", () => {
    const post = (own: ReturnType<typeof category>) =>
      categorizeOccurrence(
        { ...purchase, category: own, splits: [] },
        "monthly",
        false,
      ).categoryId;
    expect(post(category("rent"))).toBe("rent");
    expect(post(gone)).toBeNull();
    expect(post(elsewhere)).toBeNull();
  });

  it("posts a split purchase uncategorized when any category is unusable", () => {
    const result = categorizeOccurrence(
      {
        ...purchase,
        category: null,
        splits: [leg(60, category("rent")), leg(40, gone)],
      },
      "monthly",
      false,
    );
    expect(result).toEqual({ categoryId: null, splits: [] });
  });

  it("funds only an income's usable categories, and only on a debit card", () => {
    const template = {
      ...income,
      category: null,
      splits: [leg(30, category("rent")), leg(20, gone), leg(10, elsewhere)],
    };
    expect(categorizeOccurrence(template, "monthly", true)).toEqual({
      categoryId: null,
      splits: [{ categoryId: "rent", amount: 30, note: null }],
    });
    expect(categorizeOccurrence(template, "monthly", false).splits).toEqual([]);
  });

  it("turns an older income template's plain category into full funding", () => {
    expect(
      categorizeOccurrence(
        { ...income, category: category("rent"), splits: [] },
        "monthly",
        true,
      ),
    ).toEqual({
      categoryId: null,
      splits: [{ categoryId: "rent", amount: 100, note: null }],
    });
  });
});
