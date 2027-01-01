import { TransactionType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  incomeCategoryAsSplits,
  planTransactionUpdate,
  type StoredTransaction,
} from "@/lib/utils/transaction-update";

const income: StoredTransaction = {
  amount: 100,
  budgetId: "budget-1",
  categoryId: null,
  cardId: "card-1",
  transactionType: TransactionType.INCOME,
  splits: [{ categoryId: "cat-1", amount: 40 }],
};

const splitPurchase: StoredTransaction = {
  amount: 50,
  budgetId: "budget-1",
  categoryId: null,
  cardId: "card-1",
  transactionType: TransactionType.REGULAR,
  splits: [
    { categoryId: "cat-1", amount: 20 },
    { categoryId: "cat-2", amount: 30 },
  ],
};

const purchase: StoredTransaction = {
  ...splitPurchase,
  categoryId: "cat-1",
  splits: [],
};

const refusal = (plan: ReturnType<typeof planTransactionUpdate>) =>
  "refusal" in plan ? plan.refusal : null;

describe("planTransactionUpdate", () => {
  it("refuses editing a card payment, or turning a transaction into one", () => {
    expect(
      refusal(
        planTransactionUpdate(
          { ...purchase, transactionType: TransactionType.CARD_PAYMENT },
          { name: "x" },
        ),
      ),
    ).toMatch(/card payment form/);
    expect(
      refusal(
        planTransactionUpdate(purchase, {
          transactionType: TransactionType.CARD_PAYMENT,
        }),
      ),
    ).toMatch(/card payment form/);
  });

  it("refuses moving a split transaction to another budget without new splits or a category", () => {
    expect(
      refusal(planTransactionUpdate(splitPurchase, { budgetId: "budget-2" })),
    ).toMatch(/another budget/);
  });

  it("moves a split transaction that gets a category, clearing its splits and checking the category", () => {
    expect(
      planTransactionUpdate(splitPurchase, {
        budgetId: "budget-2",
        categoryId: "cat-9",
      }),
    ).toMatchObject({
      clearsSplits: true,
      newSplits: null,
      movesBudget: true,
      categoryToCheck: "cat-9",
    });
  });

  it("checks an unchanged category only when the budget moves", () => {
    expect(planTransactionUpdate(purchase, { name: "x" })).toMatchObject({
      categoryToCheck: null,
      movesBudget: false,
    });
    expect(
      planTransactionUpdate(purchase, { budgetId: "budget-2" }),
    ).toMatchObject({ categoryToCheck: "cat-1", movesBudget: true });
  });

  it("rounds income splits and checks them against the new amount", () => {
    expect(
      planTransactionUpdate(income, {
        splits: [{ categoryId: "cat-1", amount: 40.004 }],
      }),
    ).toMatchObject({
      newSplits: [{ categoryId: "cat-1", amount: 40 }],
      fundsAfterUpdate: true,
    });
    expect(
      refusal(
        planTransactionUpdate(income, {
          amount: 30,
          splits: [{ categoryId: "cat-1", amount: 40 }],
        }),
      ),
    ).toMatch(/more than the income/);
  });

  it("refuses lowering income below its stored tags, and allows lowering it to them", () => {
    expect(refusal(planTransactionUpdate(income, { amount: 39.99 }))).toMatch(
      /more than the income/,
    );
    expect(planTransactionUpdate(income, { amount: 40 })).toMatchObject({
      newSplits: null,
      clearsSplits: false,
      fundsAfterUpdate: true,
    });
  });

  it("refuses a purchase amount its stored splits no longer sum to", () => {
    expect(
      refusal(planTransactionUpdate(splitPurchase, { amount: 60 })),
    ).toMatch(/sum to the transaction amount/);
  });

  it("refuses flipping between income and spending while stored splits stay", () => {
    expect(
      refusal(
        planTransactionUpdate(splitPurchase, {
          transactionType: TransactionType.INCOME,
        }),
      ),
    ).toMatch(/between income and spending/);
    expect(
      refusal(
        planTransactionUpdate(income, {
          transactionType: TransactionType.REGULAR,
        }),
      ),
    ).toMatch(/between income and spending/);
  });

  it("clears income tags with an empty splits list", () => {
    expect(planTransactionUpdate(income, { splits: [] })).toMatchObject({
      clearsSplits: true,
      newSplits: null,
      fundsAfterUpdate: false,
    });
  });

  it("turns a category on income into one full-amount split replacing its tags", () => {
    expect(
      planTransactionUpdate(income, { categoryId: "cat-2", amount: 80 }),
    ).toMatchObject({
      newSplits: [{ categoryId: "cat-2", amount: 80 }],
      clearsSplits: false,
      categoryToCheck: null,
      fundsAfterUpdate: true,
    });
  });

  it("turns a purchase's category into a split when it becomes income", () => {
    expect(
      planTransactionUpdate(purchase, {
        transactionType: TransactionType.INCOME,
      }),
    ).toMatchObject({
      newSplits: [{ categoryId: "cat-1", amount: 50 }],
      fundsAfterUpdate: true,
    });
  });

  it("leaves a legacy income category alone when the edit doesn't touch it", () => {
    expect(
      planTransactionUpdate(
        { ...income, categoryId: "cat-1", splits: [] },
        { amount: 120 },
      ),
    ).toMatchObject({ newSplits: null, fundsAfterUpdate: false });
  });
});

describe("incomeCategoryAsSplits", () => {
  it("funds the category with the whole income, rounded to cents", () => {
    expect(
      incomeCategoryAsSplits(
        TransactionType.INCOME,
        "cat-1",
        99.999,
        undefined,
      ),
    ).toEqual({ splits: [{ categoryId: "cat-1", amount: 100 }] });
  });

  it("keeps the given splits for spending, a blank category or explicit splits", () => {
    const splits = [{ categoryId: "cat-2", amount: 10 }];
    expect(
      incomeCategoryAsSplits(TransactionType.REGULAR, "cat-1", 50, undefined),
    ).toEqual({ splits: undefined });
    expect(
      incomeCategoryAsSplits(TransactionType.INCOME, " ", 50, undefined),
    ).toEqual({ splits: undefined });
    expect(
      incomeCategoryAsSplits(TransactionType.INCOME, "cat-1", 50, splits),
    ).toEqual({ splits });
  });

  it("refuses income under a cent", () => {
    expect(
      incomeCategoryAsSplits(TransactionType.INCOME, "cat-1", 0.004, undefined),
    ).toEqual({
      refusal: "Income needs an amount above zero to fund a category",
    });
  });
});
