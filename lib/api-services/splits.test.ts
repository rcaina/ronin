import { TransactionType, type User } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientTx } from "../prisma";
import { repointSplits } from "./splits";
import { updateRecurringTransaction } from "./recurring";
import { updateTransaction } from "./transactions";

const leg = (
  categoryId: string,
  amount: number,
  note: string | null = null,
) => ({
  categoryId,
  amount,
  note,
});

const repointTemplate = async (
  transactionType: TransactionType,
  splits: ReturnType<typeof leg>[],
) => {
  const update = vi.fn().mockResolvedValue({});
  const tx = {
    transactionSplit: {
      updateMany: vi.fn().mockResolvedValue({ count: 3 }),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    recurringTransactionSplit: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      groupBy: vi.fn().mockResolvedValue([{ recurringTransactionId: "r-1" }]),
    },
    recurringTransaction: {
      findMany: vi
        .fn()
        .mockResolvedValue([
          { id: "r-1", transactionType, description: "Weekly", splits },
        ]),
      update,
    },
  } as unknown as PrismaClientTx;
  const moved = await repointSplits(tx, ["b"], "a");
  return { moved, update };
};

describe("repointSplits", () => {
  it("combines legs that land on one category, keeping the total and notes", async () => {
    const { moved, update } = await repointTemplate(TransactionType.REGULAR, [
      leg("a", 60, "food"),
      leg("a", 40, "snacks"),
      leg("c", 10),
    ]);

    expect(moved).toBe(3);
    expect(update).toHaveBeenCalledWith({
      where: { id: "r-1" },
      data: {
        splits: {
          deleteMany: {},
          createMany: { data: [leg("a", 100, "food; snacks"), leg("c", 10)] },
        },
      },
    });
  });

  it("stores a purchase left with one category as a plain category", async () => {
    const { update } = await repointTemplate(TransactionType.REGULAR, [
      leg("a", 60, "food"),
      leg("a", 40),
    ]);

    expect(update).toHaveBeenCalledWith({
      where: { id: "r-1" },
      data: {
        categoryId: "a",
        description: "Weekly\nfood",
        splits: { deleteMany: {} },
      },
    });
  });

  it("keeps income left with one category as a split", async () => {
    const { update } = await repointTemplate(TransactionType.INCOME, [
      leg("a", 60),
      leg("a", 40),
    ]);

    expect(update).toHaveBeenCalledWith({
      where: { id: "r-1" },
      data: {
        splits: { deleteMany: {}, createMany: { data: [leg("a", 100)] } },
      },
    });
  });
});

describe("updateTransaction on legs an older merge left on one category", () => {
  it("combines them instead of refusing an unchanged amount", async () => {
    const stored = {
      amount: 50,
      budgetId: "budget-1",
      categoryId: null,
      cardId: null,
      transactionType: TransactionType.REGULAR,
      splits: [leg("a", 20), leg("a", 30)],
    };
    const update = vi.fn().mockResolvedValue({});
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      transaction: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(stored)
          .mockResolvedValueOnce({ ...stored, categoryId: "a", splits: [] }),
        findMany: vi
          .fn()
          .mockResolvedValue([{ ...stored, id: "t-1", description: null }]),
        update,
      },
    } as unknown as PrismaClientTx;

    await updateTransaction(tx, "t-1", { amount: 50 }, {
      id: "user-1",
      accountId: "acct",
    } as User & { accountId: string });

    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: "t-1" },
      data: { categoryId: "a", description: null, splits: { deleteMany: {} } },
    });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("does the same for a recurring income template", async () => {
    const stored = {
      id: "r-1",
      amount: 100,
      categoryId: null,
      cardId: "card-1",
      transactionType: TransactionType.INCOME,
      description: null,
      splits: [leg("a", 60), leg("a", 40)],
    };
    const update = vi.fn().mockResolvedValue({});
    const tx = {
      recurringTransaction: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(stored)
          .mockResolvedValueOnce({ ...stored, splits: [leg("a", 100)] }),
        findMany: vi.fn().mockResolvedValue([stored]),
        update,
      },
    } as unknown as PrismaClientTx;

    await updateRecurringTransaction(tx, "r-1", { name: "Pay", amount: 100 }, {
      id: "user-1",
      accountId: "acct",
    } as User & { accountId: string });

    expect(update).toHaveBeenNthCalledWith(1, {
      where: { id: "r-1" },
      data: {
        splits: { deleteMany: {}, createMany: { data: [leg("a", 100)] } },
      },
    });
  });
});
