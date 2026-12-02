import { describe, expect, it } from "vitest";
import type { BudgetWithRelations } from "@/lib/types/budget";
import {
  getScheduledCutoff,
  isScheduled,
  notScheduledWhere,
  parseScheduledBefore,
  toStoredDate,
  withoutScheduled,
} from "@/lib/utils/scheduled";

// Local Dec 2, late evening: in zones behind UTC this is already Dec 3 in UTC.
const now = new Date(2026, 11, 2, 23, 30);
const cutoff = getScheduledCutoff(now);

describe("getScheduledCutoff", () => {
  it("is UTC midnight of the local tomorrow", () => {
    expect(cutoff.toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("rolls over month ends", () => {
    expect(getScheduledCutoff(new Date(2026, 11, 31, 9)).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });
});

describe("isScheduled", () => {
  it("treats a row dated today as not scheduled", () => {
    expect(
      isScheduled({ occurredAt: "2026-12-02T00:00:00.000Z" }, cutoff),
    ).toBe(false);
  });

  it("treats a row dated tomorrow or later as scheduled", () => {
    expect(
      isScheduled({ occurredAt: "2026-12-03T00:00:00.000Z" }, cutoff),
    ).toBe(true);
    expect(isScheduled({ occurredAt: new Date("2027-02-01") }, cutoff)).toBe(
      true,
    );
  });

  it("never treats an undated row as scheduled", () => {
    expect(isScheduled({ occurredAt: null }, cutoff)).toBe(false);
    expect(isScheduled({}, cutoff)).toBe(false);
  });
});

describe("withoutScheduled", () => {
  const today = { id: "t1", occurredAt: "2026-12-02T00:00:00.000Z" };
  const future = { id: "t2", occurredAt: "2026-12-15T00:00:00.000Z" };
  const budget = {
    id: "b1",
    transactions: [today, future],
    categories: [
      {
        id: "c1",
        transactions: [today, future],
        transactionSplits: [
          { id: "s1", transaction: today },
          { id: "s2", transaction: future },
        ],
      },
      { id: "c2", transactions: [future] },
    ],
  } as unknown as BudgetWithRelations;

  it("drops scheduled rows from the budget, its categories and their splits", () => {
    const result = withoutScheduled(budget, cutoff);
    const ids = (rows: { id: string }[] | undefined) =>
      rows?.map((row) => row.id);

    expect(ids(result.transactions)).toEqual(["t1"]);
    expect(ids(result.categories[0]?.transactions)).toEqual(["t1"]);
    expect(ids(result.categories[0]?.transactionSplits)).toEqual(["s1"]);
    expect(ids(result.categories[1]?.transactions)).toEqual([]);
    expect(result.categories[1]?.transactionSplits).toBeUndefined();
  });

  it("leaves the input untouched", () => {
    withoutScheduled(budget, cutoff);
    expect(budget.transactions).toHaveLength(2);
  });
});

describe("parseScheduledBefore", () => {
  it("parses an ISO cutoff", () => {
    expect(parseScheduledBefore(cutoff.toISOString())).toEqual(cutoff);
  });

  it("ignores a missing or invalid value", () => {
    expect(parseScheduledBefore(null)).toBeNull();
    expect(parseScheduledBefore("not-a-date")).toBeNull();
    expect(parseScheduledBefore("1")).toBeNull();
  });
});

describe("notScheduledWhere", () => {
  it("keeps undated rows and rows before the cutoff", () => {
    expect(notScheduledWhere(cutoff)).toEqual({
      AND: [{ OR: [{ occurredAt: null }, { occurredAt: { lt: cutoff } }] }],
    });
  });

  it("adds no condition without a cutoff", () => {
    expect(notScheduledWhere(null)).toEqual({});
  });
});

describe("toStoredDate", () => {
  it("stores the given calendar day at UTC midnight", () => {
    expect(toStoredDate("2026-12-02").toISOString()).toBe(
      "2026-12-02T00:00:00.000Z",
    );
  });

  it("is not scheduled on the day it names", () => {
    expect(isScheduled({ occurredAt: toStoredDate("2026-12-02") }, cutoff)).toBe(
      false,
    );
  });
});
