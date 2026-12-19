import type { User } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientTx } from "../prisma";
import { HttpError } from "../errors";
import { mergeCards } from "./cards";

const user = { id: "user-1", accountId: "acct" } as User & {
  accountId: string;
};

const generalCard = (id: string) => ({
  id,
  userId: "user-1",
  budgetId: null,
  deleted: null,
  name: id,
  lastFourDigits: null,
});

const leg = (id: string, linkedTransactionId: string, budgetId: string) => ({
  id,
  linkedTransactionId,
  card: { budgetId },
});

const fakeTx = (legs: unknown[]) => {
  const transactionUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    card: {
      findMany: vi
        .fn()
        .mockResolvedValueOnce([generalCard("source"), generalCard("target")])
        .mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue(generalCard("target")),
    },
    transaction: {
      findMany: vi.fn().mockResolvedValue(legs),
      updateMany: transactionUpdateMany,
    },
    recurringTransaction: {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  } as unknown as PrismaClientTx;
  return { tx, transactionUpdateMany };
};

const merge = { sourceIds: ["source"], targetId: "target" };

describe("mergeCards with card payments between the merged cards", () => {
  it("refuses when both legs of a transfer would land on one card", async () => {
    const { tx, transactionUpdateMany } = fakeTx([
      leg("a", "b", "budget-1"),
      leg("b", "a", "budget-1"),
    ]);

    const error = await mergeCards(tx, merge, user).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).statusCode).toBe(409);
    expect((error as HttpError).details).toEqual({ collapsedTransfers: 1 });
    expect(transactionUpdateMany).not.toHaveBeenCalled();
  });

  it("deletes both legs and merges when asked to", async () => {
    const { tx, transactionUpdateMany } = fakeTx([
      leg("a", "b", "budget-1"),
      leg("b", "a", "budget-1"),
    ]);

    await mergeCards(tx, { ...merge, deleteCollapsedTransfers: true }, user);

    const deleteCall = transactionUpdateMany.mock.calls[0]![0] as {
      where: { id: { in: string[] } };
      data: { deleted: Date };
    };
    expect(deleteCall.where.id.in.sort()).toEqual(["a", "b"]);
    expect(deleteCall.data.deleted).toBeInstanceOf(Date);
  });

  it("merges when the legs stay on different cards after the merge", async () => {
    const { tx } = fakeTx([
      { id: "a", linkedTransactionId: "b", card: { budgetId: null } },
      { id: "b", linkedTransactionId: "a", card: { budgetId: "budget-1" } },
    ]);

    await expect(mergeCards(tx, merge, user)).resolves.toBeDefined();
  });

  it("merges when the other leg is on a card outside the merge", async () => {
    const { tx, transactionUpdateMany } = fakeTx([leg("a", "b", "budget-1")]);

    await expect(mergeCards(tx, merge, user)).resolves.toBeDefined();
    expect(
      transactionUpdateMany.mock.calls.some(
        ([args]) =>
          (args as { data: object }).data &&
          "deleted" in (args as { data: object }).data,
      ),
    ).toBe(false);
  });
});
