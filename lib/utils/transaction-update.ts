import { TransactionType, type Transaction } from "@prisma/client";
import {
  normalizeSplits,
  splitsRefusal,
  type TransactionSplitInput,
  type UpdateTransactionSchema,
} from "@/lib/api-schemas/transactions";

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

  const hasSplits = !!data.splits && data.splits.length > 0;
  // `splits: []` clears an income's category tags.
  const clearsSplits =
    !hasSplits && (data.splits !== undefined || nonEmpty(data.categoryId));

  const finalBudgetId = data.budgetId ?? current.budgetId;
  const movesBudget = finalBudgetId !== current.budgetId;
  if (movesBudget && current.splits.length > 0 && !hasSplits && !clearsSplits) {
    return {
      refusal:
        "Moving a split transaction to another budget requires new splits or a category",
    };
  }

  const finalType = data.transactionType ?? current.transactionType;
  const finalAmount = data.amount ?? current.amount;
  const splits = data.splits && normalizeSplits(finalType, data.splits);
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
        (data.splits === undefined &&
          !clearsSplits &&
          current.splits.length > 0)),
  };
}

const nonEmpty = (value: string | null | undefined): value is string =>
  !!value && value.trim() !== "";
