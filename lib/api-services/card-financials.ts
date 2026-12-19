import { type CardPaymentLeg, CardType, TransactionType } from "@prisma/client";
import { roundToCents } from "../utils";
import { receivesCardPayment } from "../utils/transactions";

export type CardTransaction = {
  amount: number;
  transactionType: TransactionType;
  paymentLeg?: CardPaymentLeg | null;
};

export const isCreditCardType = (cardType: CardType) =>
  cardType === CardType.CREDIT || cardType === CardType.BUSINESS_CREDIT;

export const isDebitCardType = (cardType: CardType) =>
  cardType === CardType.DEBIT || cardType === CardType.BUSINESS_DEBIT;

/**
 * Computes amountSpent and the effective spendingLimit from a card's own
 * type/limit/transactions. Shared by `calculateCardFinancials` (a single
 * card) and `calculateGeneralCardFinancials` (rolling up a general card's
 * linked budget cards) so the spend math lives in exactly one place.
 *
 * Sign conventions (amounts are stored positive):
 * - REGULAR purchases increase spending / the credit balance
 * - RETURN refunds reduce spending / the credit balance
 * - CARD_PAYMENT is money out on the paying card. On the receiving card it
 *   reduces a credit or cash card's balance and, like INCOME, adds to a debit
 *   card's limit
 * - INCOME is never spending; on debit cards it determines the effective
 *   spending limit (money deposited on the card)
 */
function computeCardFinancials(
  cardType: CardType,
  spendingLimit: number | null,
  transactions: CardTransaction[],
): { amountSpent: number; spendingLimit: number | null } {
  const isDebit = isDebitCardType(cardType);
  const received = (transaction: CardTransaction) =>
    transaction.transactionType === TransactionType.CARD_PAYMENT &&
    receivesCardPayment(cardType, transaction.paymentLeg);

  const amountSpent = transactions.reduce((sum, transaction) => {
    switch (transaction.transactionType) {
      case TransactionType.INCOME:
        return sum;
      case TransactionType.RETURN:
        return sum - transaction.amount;
      case TransactionType.CARD_PAYMENT:
        if (!received(transaction)) return sum + transaction.amount;
        return isDebit ? sum : sum - transaction.amount;
      default:
        return sum + transaction.amount;
    }
  }, 0);

  let effectiveSpendingLimit = spendingLimit;
  if (isDebit) {
    const cardIncome = transactions.reduce(
      (sum, transaction) =>
        transaction.transactionType === TransactionType.INCOME ||
        received(transaction)
          ? sum + transaction.amount
          : sum,
      0,
    );
    effectiveSpendingLimit = cardIncome > 0 ? roundToCents(cardIncome) : null;
  }

  return {
    amountSpent: roundToCents(amountSpent),
    spendingLimit: effectiveSpendingLimit,
  };
}

/** Leaves out card payments, for callers that want spending without them; balances keep them. */
export const withoutCardPayments = <T extends CardTransaction>(
  transactions: T[],
): T[] =>
  transactions.filter(
    (transaction) =>
      transaction.transactionType !== TransactionType.CARD_PAYMENT,
  );

/**
 * Computes amountSpent and the effective spendingLimit for a card from its
 * transactions, replacing the per-endpoint copies of this logic.
 * `spendingTransactions` narrows amountSpent/spendingLimit (e.g. to one month);
 * balance always nets every transaction, payments included.
 */
export function calculateCardFinancials<
  T extends {
    cardType: CardType;
    spendingLimit: number | null;
    transactions: CardTransaction[];
  },
>(card: T, spendingTransactions: CardTransaction[] = card.transactions) {
  const { amountSpent, spendingLimit } = computeCardFinancials(
    card.cardType,
    card.spendingLimit,
    spendingTransactions,
  );
  const { amountSpent: balance } = computeCardFinancials(
    card.cardType,
    card.spendingLimit,
    card.transactions,
  );

  return {
    ...card,
    amountSpent,
    balance,
    spendingLimit,
    transactions: undefined, // Remove transactions from response
  };
}

/**
 * Computes amountSpent (and, for debit templates, the aggregate spendingLimit)
 * for a general/template card by rolling up the financials of every budget
 * card linked to it, reusing the same per-card math as `calculateCardFinancials`
 * rather than re-deriving it here.
 */
export function calculateGeneralCardFinancials<
  T extends {
    cardType: CardType;
    spendingLimit: number | null;
    transactions: CardTransaction[];
    budgetCards: {
      cardType: CardType;
      spendingLimit: number | null;
      transactions: CardTransaction[];
    }[];
  },
>(card: T, excludeCardPayments = false) {
  // Transactions recorded directly on the template card count too, alongside
  // the rollup of every linked budget card.
  const rollUp = (
    pick: (transactions: CardTransaction[]) => CardTransaction[],
  ) =>
    [card, ...card.budgetCards].map((each) =>
      computeCardFinancials(
        each.cardType,
        each.spendingLimit,
        pick(each.transactions),
      ),
    );
  const spendingFinancials = rollUp((transactions) =>
    excludeCardPayments ? withoutCardPayments(transactions) : transactions,
  );
  const sumSpent = (financials: { amountSpent: number }[]) =>
    financials.reduce((sum, each) => sum + each.amountSpent, 0);
  const amountSpent = sumSpent(spendingFinancials);
  const balance = sumSpent(rollUp((transactions) => transactions));

  let spendingLimit = card.spendingLimit;
  if (isDebitCardType(card.cardType)) {
    const aggregatedLimit = spendingFinancials.reduce(
      (sum, each) => sum + (each.spendingLimit ?? 0),
      0,
    );
    spendingLimit = aggregatedLimit > 0 ? roundToCents(aggregatedLimit) : null;
  }

  return {
    ...card,
    amountSpent: roundToCents(amountSpent),
    balance: roundToCents(balance),
    spendingLimit,
    transactions: undefined, // Remove transactions from response
    budgetCards: undefined, // Remove nested budget cards from response
  };
}
