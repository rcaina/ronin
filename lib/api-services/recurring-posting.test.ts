import { CardType, PeriodType, TransactionType } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientTx } from "../prisma";
import { postDueOccurrencesForTemplate } from "./recurring";

vi.mock("./notifications", () => ({
  notifyRecurringPosted: vi.fn().mockResolvedValue([]),
  pushNotifications: vi.fn(),
}));

type Template = Parameters<typeof postDueOccurrencesForTemplate>[1];

const now = new Date("2026-06-15T00:00:00Z");
const budget = {
  id: "budget-1",
  status: "ACTIVE" as const,
  startAt: new Date("2026-01-01T00:00:00Z"),
  endAt: null,
};
const category = { id: "cat-1", budgetId: "budget-1", deleted: null };

const template = (overrides: Partial<Template>) =>
  ({
    id: "r-1",
    name: "Paycheck",
    description: null,
    amount: 100,
    transactionType: TransactionType.INCOME,
    frequency: PeriodType.MONTHLY,
    nextRunAt: new Date("2026-06-10T00:00:00Z"),
    anchorDay: 10,
    endAt: null,
    paused: false,
    deleted: null,
    cardId: "card-1",
    accountId: "acct",
    userId: "user-1",
    category: null,
    splits: [{ amount: 100, note: null, category }],
    ...overrides,
  }) as Template;

const fakeTx = (cardType: CardType) => {
  const create = vi.fn().mockResolvedValue({});
  const update = vi.fn().mockResolvedValue({});
  const tx = {
    card: {
      findUniqueOrThrow: vi
        .fn()
        .mockResolvedValue({ budgetId: "budget-1", deleted: null, cardType }),
    },
    transaction: { findFirst: vi.fn().mockResolvedValue(null), create },
    recurringTransaction: { update },
  } as unknown as PrismaClientTx;
  return { tx, create, update };
};

describe("postDueOccurrencesForTemplate", () => {
  it.each([
    [CardType.DEBIT, true],
    [CardType.CREDIT, false],
  ])("on a budget card of type %s, funds: %s", async (cardType, funds) => {
    const { tx, create } = fakeTx(cardType);

    await postDueOccurrencesForTemplate(tx, template({}), [budget], now, 25);

    const { data } = create.mock.calls[0]![0] as { data: object };
    expect("splits" in data).toBe(funds);
  });

  it("pauses a template already past its end date", async () => {
    const { tx, create, update } = fakeTx(CardType.DEBIT);

    const result = await postDueOccurrencesForTemplate(
      tx,
      template({ endAt: new Date("2026-06-01T00:00:00Z") }),
      [budget],
      now,
      25,
    );

    expect(result.posted).toBe(0);
    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: { id: "r-1" },
      data: { paused: true },
    });
  });
});
