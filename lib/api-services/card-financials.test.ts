import { CardType, TransactionType } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  calculateCardFinancials,
  calculateGeneralCardFinancials,
} from "@/lib/api-services/card-financials";

// The function's inferred return type collapses to `never`, so pin the fields under test.
type Financials = { amountSpent: number; balance: number };

const tx = (transactionType: TransactionType, amount: number) => ({
  amount,
  transactionType,
});

describe("calculateCardFinancials balance", () => {
  const octoberCharge = tx(TransactionType.REGULAR, 500);
  const novemberCharge = tx(TransactionType.REGULAR, 120);
  const payment = tx(TransactionType.CARD_PAYMENT, 500);
  const credit = {
    cardType: CardType.CREDIT,
    spendingLimit: 1000,
    transactions: [octoberCharge, novemberCharge, payment],
  };

  it("nets payments into a credit card's balance while a month's spending leaves them out", () => {
    const result: Financials = calculateCardFinancials(credit, [
      novemberCharge,
    ]);
    expect(result.amountSpent).toBe(120);
    expect(result.balance).toBe(120);
  });

  it("equals amountSpent when no narrower spending list is given", () => {
    const result: Financials = calculateCardFinancials(credit);
    expect(result.amountSpent).toBe(120);
    expect(result.balance).toBe(120);
  });

  it("reports the full balance when this month has no charges", () => {
    const result: Financials = calculateCardFinancials(
      { ...credit, transactions: [octoberCharge] },
      [],
    );
    expect(result.amountSpent).toBe(0);
    expect(result.balance).toBe(500);
  });
});

describe("calculateGeneralCardFinancials balance", () => {
  it("keeps payments in the balance when spending leaves them out", () => {
    const budgetCard = {
      cardType: CardType.CREDIT,
      spendingLimit: 1000,
      transactions: [
        tx(TransactionType.REGULAR, 500),
        tx(TransactionType.CARD_PAYMENT, 200),
      ],
    };
    const result: Financials = calculateGeneralCardFinancials(
      { ...budgetCard, transactions: [], budgetCards: [budgetCard] },
      true,
    );
    expect(result.amountSpent).toBe(500);
    expect(result.balance).toBe(300);
  });
});
