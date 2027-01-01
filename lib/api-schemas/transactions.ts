import { z } from "zod";
import { TransactionType } from "@prisma/client";
import { roundToCents } from "@/lib/utils";

// Schema for a single split leg of a transaction (one category's share of the
// total transaction amount).
export const transactionSplitInputSchema = z.object({
  categoryId: z.string().min(1),
  amount: z.number().positive(),
  note: z.string().optional(),
});

export type TransactionSplitInput = z.infer<typeof transactionSplitInputSchema>;

/** Income splits rounded to cents, as category funding sums them, so totals are checked on what's stored. */
export function normalizeSplits<T extends TransactionSplitInput>(
  transactionType: TransactionType,
  splits: T[],
): T[] {
  return transactionType === TransactionType.INCOME
    ? splits.map((split) => ({ ...split, amount: roundToCents(split.amount) }))
    : splits;
}

/**
 * Why `splits` can't go on a transaction of this type and amount, or null when
 * they fit. A purchase or return splits fully across two or more categories;
 * income tags any part of itself to categories (none clears the tags).
 */
export function splitsRefusal(
  transactionType: TransactionType,
  splits: Pick<TransactionSplitInput, "amount" | "categoryId">[],
  amount: number,
): { field: "transactionType" | "splits"; message: string } | null {
  if (new Set(splits.map((split) => split.categoryId)).size < splits.length) {
    return { field: "splits", message: "Each category can only appear once" };
  }
  const over = roundToCents(
    splits.reduce((total, split) => total + split.amount, 0) - amount,
  );
  if (transactionType === TransactionType.INCOME) {
    if (splits.some((split) => split.amount <= 0)) {
      return {
        field: "splits",
        message: "Each category needs at least one cent",
      };
    }
    return over > 0
      ? {
          field: "splits",
          message: "Category amounts can't add up to more than the income",
        }
      : null;
  }
  if (
    transactionType !== TransactionType.REGULAR &&
    transactionType !== TransactionType.RETURN
  ) {
    return {
      field: "transactionType",
      message:
        "Splits are only supported for REGULAR, RETURN or INCOME transactions",
    };
  }
  if (splits.length < 2) {
    return {
      field: "splits",
      message: "A split needs at least two categories",
    };
  }
  return over !== 0
    ? {
        field: "splits",
        message: "Split amounts must sum to the transaction amount",
      }
    : null;
}

// Zod schemas for API validation
const createTransactionBaseSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  amount: z.number(), // Allow any number (positive, negative, or zero)
  budgetId: z.string().min(1, "Budget is required"),
  categoryId: z.string().optional(), // Optional for card payments
  cardId: z.string().optional(),
  createdAt: z.string().optional(),
  occurredAt: z.string().optional(),
  transactionType: z
    .nativeEnum(TransactionType)
    .optional()
    .default(TransactionType.REGULAR),
  splits: z.array(transactionSplitInputSchema).optional(),
});

export const createTransactionSchema = createTransactionBaseSchema
  .transform((data) =>
    data.splits
      ? { ...data, splits: normalizeSplits(data.transactionType, data.splits) }
      : data,
  )
  .superRefine((data, ctx) => {
    if (!data.splits) {
      return;
    }

    if (data.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["categoryId"],
        message: "categoryId must not be set when splits are provided",
      });
    }

    const refusal = splitsRefusal(
      data.transactionType,
      data.splits,
      data.amount,
    );
    if (refusal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [refusal.field],
        message: refusal.message,
      });
    }
  });

// Schema for card payment transactions
export const createCardPaymentSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  amount: z.number().positive("Payment amount must be positive"),
  budgetId: z.string().min(1, "Budget is required"),
  fromCardId: z.string().min(1, "Source card is required"),
  toCardId: z.string().min(1, "Destination card is required"),
  createdAt: z.string().optional(),
  occurredAt: z.string().optional(),
});

// Editing a card payment rewrites both legs; the budget stays fixed.
export const updateCardPaymentSchema = createCardPaymentSchema.omit({
  budgetId: true,
  createdAt: true,
});

// Schema for creating several transactions atomically (e.g. a receipt split
// across multiple categories).
export const createTransactionsBatchSchema = z.object({
  transactions: z
    .array(createTransactionSchema)
    .min(1, "At least one transaction is required"),
});

const updateTransactionBaseSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  amount: z.number().optional(), // Allow any number (positive, negative, or zero)
  budgetId: z.string().min(1, "Budget is required").optional(),
  categoryId: z.string().optional(), // Optional for card payments
  cardId: z.string().optional(),
  createdAt: z.string().optional(),
  occurredAt: z.string().optional(),
  transactionType: z.nativeEnum(TransactionType).optional(),
  // Checked with `splitsRefusal` in the service, against the final type and amount.
  splits: z.array(transactionSplitInputSchema).optional(),
});

export const updateTransactionSchema = updateTransactionBaseSchema.superRefine(
  (data, ctx) => {
    if (!data.splits) {
      return;
    }

    if (data.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["categoryId"],
        message: "categoryId must not be set when splits are provided",
      });
    }
  },
);

// Export inferred types for convenience
export type CreateTransactionSchema = z.infer<typeof createTransactionSchema>;
export type UpdateTransactionSchema = z.infer<typeof updateTransactionSchema>;
export type CreateCardPaymentSchema = z.infer<typeof createCardPaymentSchema>;
export type UpdateCardPaymentSchema = z.infer<typeof updateCardPaymentSchema>;
export type CreateTransactionsBatchSchema = z.infer<
  typeof createTransactionsBatchSchema
>;

// A single mapped CSV row sent to the import endpoint. All values arrive as
// raw strings; parsing/validation happens server-side via
// `lib/utils/transaction-import.ts` (mirrored client-side for the preview).
export const importTransactionRowSchema = z.object({
  date: z.string().default(""),
  name: z.string().default(""),
  amount: z.string().default(""),
  category: z.string().default(""),
  card: z.string().default(""),
  type: z.string().default(""),
});

// CSV import request: which budget the rows post into, the mapped rows, and
// whether to actually persist (`commit`) or just return a validated preview.
export const importTransactionsSchema = z.object({
  budgetId: z.string().min(1, "Budget is required"),
  rows: z
    .array(importTransactionRowSchema)
    .min(1, "At least one row is required"),
  commit: z.boolean().default(false),
});

export type ImportTransactionRowSchema = z.infer<
  typeof importTransactionRowSchema
>;
export type ImportTransactionsSchema = z.infer<typeof importTransactionsSchema>;
