import { CardPaymentLeg, CardType, TransactionType } from "@prisma/client";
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

describe("calculateCardFinancials transfers", () => {
  type DebitFinancials = Financials & { spendingLimit: number | null };
  const leg = (paymentLeg: CardPaymentLeg, amount: number) => ({
    ...tx(TransactionType.CARD_PAYMENT, amount),
    paymentLeg,
  });

  it("adds a received transfer to a debit card's limit", () => {
    const result: DebitFinancials = calculateCardFinancials({
      cardType: CardType.DEBIT,
      spendingLimit: null,
      transactions: [
        tx(TransactionType.INCOME, 1000),
        tx(TransactionType.REGULAR, 100),
        leg(CardPaymentLeg.TO, 300),
      ],
    });
    expect(result.spendingLimit).toBe(1300);
    expect(result.amountSpent).toBe(100);
  });

  it("gives a debit card that only received a transfer a limit", () => {
    const result: DebitFinancials = calculateCardFinancials({
      cardType: CardType.DEBIT,
      spendingLimit: null,
      transactions: [leg(CardPaymentLeg.TO, 300)],
    });
    expect(result.spendingLimit).toBe(300);
    expect(result.amountSpent).toBe(0);
  });

  it("counts a sent transfer as money out", () => {
    const result: DebitFinancials = calculateCardFinancials({
      cardType: CardType.DEBIT,
      spendingLimit: null,
      transactions: [
        tx(TransactionType.INCOME, 1000),
        leg(CardPaymentLeg.FROM, 300),
      ],
    });
    expect(result.spendingLimit).toBe(1000);
    expect(result.amountSpent).toBe(300);
  });

  it("reduces what a cash card has used when it receives a transfer", () => {
    const result: Financials = calculateCardFinancials({
      cardType: CardType.CASH,
      spendingLimit: 500,
      transactions: [
        tx(TransactionType.REGULAR, 200),
        leg(CardPaymentLeg.TO, 50),
      ],
    });
    expect(result.amountSpent).toBe(150);
  });

  it("treats a legacy payment with no leg on a debit card as money out", () => {
    const result: Financials = calculateCardFinancials({
      cardType: CardType.DEBIT,
      spendingLimit: null,
      transactions: [tx(TransactionType.CARD_PAYMENT, 80)],
    });
    expect(result.amountSpent).toBe(80);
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
