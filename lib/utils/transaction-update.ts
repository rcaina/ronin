import { TransactionType, type Transaction } from "@prisma/client";
import { roundToCents } from "@/lib/utils";
import {
  normalizeSplits,
  splitsRefusal,
  type TransactionSplitInput,
  type UpdateTransactionSchema,
} from "@/lib/api-schemas/transactions";

export const INCOME_NEEDS_DEBIT_CARD =
  "Only income on a debit card can fund a category";

export type StoredTransaction = Pick<
  Transaction,
  "amount" | "budgetId" | "categoryId" | "cardId" | "transactionType"
> & { splits: Pick<TransactionSplitInput, "amount" | "categoryId">[] };

export type TransactionUpdatePlan = {
  /** Splits that replace the stored ones, or null to leave them. */
  newSplits: TransactionSplitInput[] | null;
  clearsSplits: boolean;
  finalBudgetId: string;
  movesBudget: boolean;
  finalCardId: string | null;
  /** A category the service must confirm sits in the final budget. */
  categoryToCheck: string | null;
  /** The transaction is income that still funds categories once saved. */
  fundsAfterUpdate: boolean;
};

/**
 * The rules for an edit that need no database: what happens to the splits,
 * which checks the service still owes, or why the edit is refused.
 */
export function planTransactionUpdate(
  current: StoredTransaction,
  data: UpdateTransactionSchema,
): { refusal: string } | TransactionUpdatePlan {
  // Both legs must change together, which only the card-payment route does.
  if (
    current.transactionType === TransactionType.CARD_PAYMENT ||
    data.transactionType === TransactionType.CARD_PAYMENT
  ) {
    return {
      refusal:
        "Card payments are recorded and edited from the card payment form",
    };
  }

  const finalType = data.transactionType ?? current.transactionType;
  const finalAmount = data.amount ?? current.amount;
  // A purchase turning into income brings its category along; legacy income keeps its own.
  const funding = incomeCategoryAsSplits(
    finalType,
    data.categoryId !== undefined ||
      current.transactionType === TransactionType.INCOME
      ? data.categoryId
      : current.categoryId,
    finalAmount,
    data.splits,
  );
  if ("refusal" in funding) return funding;
  const payloadSplits = funding.splits;

  const hasSplits = !!payloadSplits && payloadSplits.length > 0;
  // `splits: []` clears an income's category tags.
  const clearsSplits =
    !hasSplits && (payloadSplits !== undefined || nonEmpty(data.categoryId));

  const finalBudgetId = data.budgetId ?? current.budgetId;
  const movesBudget = finalBudgetId !== current.budgetId;
  if (movesBudget && current.splits.length > 0 && !hasSplits && !clearsSplits) {
    return {
      refusal:
        "Moving a split transaction to another budget requires new splits or a category",
    };
  }

  const splits = payloadSplits && normalizeSplits(finalType, payloadSplits);
  if (splits !== undefined) {
    const refused = splitsRefusal(finalType, splits, finalAmount);
    if (refused) return { refusal: refused.message };
  } else if (
    !clearsSplits &&
    current.splits.length > 0 &&
    (data.amount !== undefined || data.transactionType !== undefined)
  ) {
    // Income splits fund categories and purchase splits spend from them, so
    // the same rows can't silently switch meaning.
    if (
      (finalType === TransactionType.INCOME) !==
      (current.transactionType === TransactionType.INCOME)
    ) {
      return {
        refusal:
          "Changing between income and spending needs new splits or a category",
      };
    }
    const refused = splitsRefusal(finalType, current.splits, finalAmount);
    if (refused) return { refusal: refused.message };
  }

  // A category must sit in the final budget whenever it is set or the budget changes.
  const finalCategoryId = data.categoryId ?? current.categoryId;
  const categoryToCheck =
    !hasSplits &&
    nonEmpty(finalCategoryId) &&
    (movesBudget || finalCategoryId !== current.categoryId)
      ? finalCategoryId
      : null;

  return {
    newSplits: hasSplits ? splits! : null,
    clearsSplits,
    finalBudgetId,
    movesBudget,
    finalCardId: data.cardId ?? current.cardId,
    categoryToCheck,
    fundsAfterUpdate:
      finalType === TransactionType.INCOME &&
      (hasSplits ||
        (payloadSplits === undefined &&
          !clearsSplits &&
          current.splits.length > 0)),
  };
}

/**
 * Income given a plain category funds it with the whole amount, stored as one
 * split; anything else keeps the splits it came with.
 */
export function incomeCategoryAsSplits(
  type: TransactionType,
  categoryId: string | null | undefined,
  amount: number,
  splits: TransactionSplitInput[] | undefined,
): { refusal: string } | { splits: TransactionSplitInput[] | undefined } {
  if (
    type !== TransactionType.INCOME ||
    !nonEmpty(categoryId) ||
    splits !== undefined
  ) {
    return { splits };
  }
  const funded = roundToCents(amount);
  if (funded <= 0) {
    return { refusal: "Income needs an amount above zero to fund a category" };
  }
  return { splits: [{ categoryId, amount: funded }] };
}

const nonEmpty = (value: string | null | undefined): value is string =>
  !!value && value.trim() !== "";
