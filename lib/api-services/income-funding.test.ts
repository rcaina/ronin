import { CardType, TransactionType, type User } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientTx } from "../prisma";
import { createTransactionSchema } from "../api-schemas/transactions";
import { createTransaction, updateTransaction } from "./transactions";

const user = { id: "user-1", accountId: "acct" } as User & {
  accountId: string;
};

const fakeTx = (cardType: CardType | null, current?: unknown) => {
  const create = vi.fn().mockResolvedValue({ id: "t-1" });
  const update = vi.fn().mockResolvedValue({ id: "t-1" });
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    budget: { findFirst: vi.fn().mockResolvedValue({ status: "ACTIVE" }) },
    category: { findMany: vi.fn().mockResolvedValue([{ id: "cat-1" }]) },
    card: {
      findFirst: vi
        .fn()
        .mockResolvedValue(cardType ? { id: "card-1", cardType } : null),
    },
    transaction: {
      create,
      update,
      findFirst: vi.fn().mockResolvedValue(current),
    },
  } as unknown as PrismaClientTx;
  return { tx, create, update };
};

const incomeCreate = (cardId?: string) =>
  createTransactionSchema.parse({
    amount: 100,
    budgetId: "budget-1",
    cardId,
    transactionType: TransactionType.INCOME,
    splits: [{ categoryId: "cat-1", amount: 40.004 }],
  });

const storedIncome = {
  amount: 100,
  budgetId: "budget-1",
  categoryId: null,
  cardId: "card-1",
  transactionType: TransactionType.INCOME,
  splits: [{ amount: 40 }],
};

describe("income funding", () => {
  it("funds a category from income on a debit card, rounded to cents", async () => {
    const { tx, create } = fakeTx(CardType.DEBIT);

    await createTransaction(tx, incomeCreate("card-1"), user);

    const data = (
      create.mock.calls[0]![0] as {
        data: { splits: { createMany: { data: { amount: number }[] } } };
      }
    ).data;
    expect(data.splits.createMany.data[0]!.amount).toBe(40);
  });

  it("refuses funding from income without a card", async () => {
    const { tx, create } = fakeTx(null);

    await expect(createTransaction(tx, incomeCreate(), user)).rejects.toThrow(
      "Only income on a debit card can fund a category",
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses funding from income on a credit card", async () => {
    const { tx } = fakeTx(CardType.CREDIT);

    await expect(
      createTransaction(tx, incomeCreate("card-1"), user),
    ).rejects.toThrow("Only income on a debit card can fund a category");
  });

  it("rounds income splits on update before storing them", async () => {
    const { tx, update } = fakeTx(CardType.DEBIT, storedIncome);

    await updateTransaction(
      tx,
      "t-1",
      { splits: [{ categoryId: "cat-1", amount: 40.004 }] },
      user,
    );

    const data = (
      update.mock.calls[0]![0] as {
        data: { splits: { createMany: { data: { amount: number }[] } } };
      }
    ).data;
    expect(data.splits.createMany.data[0]!.amount).toBe(40);
  });

  it("refuses removing the card from income that keeps its funding", async () => {
    const { tx, update } = fakeTx(CardType.DEBIT, storedIncome);

    await expect(
      updateTransaction(tx, "t-1", { cardId: "" }, user),
    ).rejects.toThrow("Only income on a debit card can fund a category");
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses a category whose rounded funding exceeds the income", async () => {
    const { tx, create } = fakeTx(CardType.DEBIT);

    await expect(
      createTransaction(
        tx,
        createTransactionSchema.parse({
          amount: 0.015,
          budgetId: "budget-1",
          cardId: "card-1",
          categoryId: "cat-1",
          transactionType: TransactionType.INCOME,
        }),
        user,
      ),
    ).rejects.toThrow("can't add up to more than the income");
    expect(create).not.toHaveBeenCalled();
  });
});
