import type {
  CreateTransactionRequest,
  UpdateTransactionRequest,
  TransactionWithRelations,
} from "@/lib/types/transaction";
import type {
  CreateCardPaymentSchema,
  UpdateCardPaymentSchema,
} from "@/lib/api-schemas/transactions";
import type {
  ImportPreviewRow,
  RawImportRow,
} from "@/lib/utils/transaction-import";
import { parseErrorResponse } from "./http";

export interface ImportPreviewResponse {
  budgetName: string;
  preview: ImportPreviewRow[];
}

export interface ImportCommitResponse {
  imported: number;
  skipped: number;
}

interface CardPaymentResponse {
  message: string;
  result?: {
    fromTransaction: TransactionWithRelations;
    toTransaction: TransactionWithRelations;
  };
  errors?: Array<{ message: string }>;
}

export const getTransactions = async (
  page = 1,
  limit = 20,
): Promise<{
  transactions: TransactionWithRelations[];
  pagination: {
    page: number;
    limit: number;
    totalCount: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}> => {
  const params = new URLSearchParams({
    page: page.toString(),
    limit: limit.toString(),
  });

  const response = await fetch(`/api/transactions?${params}`);
  if (!response.ok) {
    throw new Error("Failed to fetch transactions");
  }

  return response.json() as Promise<{
    transactions: TransactionWithRelations[];
    pagination: {
      page: number;
      limit: number;
      totalCount: number;
      totalPages: number;
      hasNextPage: boolean;
      hasPreviousPage: boolean;
    };
  }>;
};

export const createTransaction = async (
  data: CreateTransactionRequest,
): Promise<TransactionWithRelations> => {
  const response = await fetch("/api/transactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    throw new Error("Failed to create transaction");
  }

  return response.json() as Promise<TransactionWithRelations>;
};

export const createTransactionsBatch = async (
  transactions: CreateTransactionRequest[],
): Promise<TransactionWithRelations[]> => {
  const response = await fetch("/api/transactions/batch", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ transactions }),
  });

  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    throw new Error(error?.message ?? "Failed to create transactions");
  }

  const result = (await response.json()) as {
    transactions: TransactionWithRelations[];
  };
  return result.transactions;
};

export const updateTransaction = async (
  id: string,
  data: UpdateTransactionRequest,
): Promise<TransactionWithRelations> => {
  const response = await fetch(`/api/transactions/${id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    throw new Error("Failed to update transaction");
  }

  const result = (await response.json()) as {
    message: string;
    transaction: TransactionWithRelations;
  };

  if (!result.transaction) {
    throw new Error("No transaction returned from server");
  }

  return result.transaction;
};

export const deleteTransaction = async (id: string): Promise<void> => {
  const response = await fetch(`/api/transactions/${id}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    throw new Error(`Failed to delete transaction: ${response.statusText}`);
  }
};

export const createCardPayment = async (
  data: CreateCardPaymentSchema,
): Promise<{
  fromTransaction: TransactionWithRelations;
  toTransaction: TransactionWithRelations;
}> => {
  const response = await fetch("/api/transactions/card-payment", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });

  const result = (await response.json()) as CardPaymentResponse;

  if (!response.ok) {
    throw new Error(result.message ?? "Failed to create card payment");
  }

  if (!result.result) {
    throw new Error("No card payment result returned from server");
  }

  return result.result;
};

export interface CardPaymentDetails {
  name: string | null;
  description: string | null;
  amount: number;
  budgetId: string;
  occurredAt: string | null;
  fromCardId: string | null;
  toCardId: string | null;
}

export const getCardPayment = async (
  id: string,
): Promise<CardPaymentDetails> => {
  const response = await fetch(`/api/transactions/card-payment/${id}`);
  if (!response.ok) return parseErrorResponse(response);
  const result = (await response.json()) as { payment: CardPaymentDetails };
  return result.payment;
};

export const updateCardPayment = async (
  id: string,
  data: UpdateCardPaymentSchema,
): Promise<void> => {
  const response = await fetch(`/api/transactions/card-payment/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok) return parseErrorResponse(response);
};

// Fetches the account's transactions as a CSV and triggers a browser
// download. Export is free (no paywall), so no UpgradeRequiredError handling.
export const exportTransactionsCsv = async (): Promise<void> => {
  const response = await fetch("/api/transactions/export");
  if (!response.ok) return parseErrorResponse(response);

  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const filename = match?.[1] ?? "ronin-transactions.csv";

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// Preview (dry-run) the import: server validates rows, matches categories,
// and flags duplicates without persisting anything. Throws
// UpgradeRequiredError on the 402 paywall so the modal can open UpgradeModal.
export const previewImportTransactions = async (
  budgetId: string,
  rows: RawImportRow[],
): Promise<ImportPreviewResponse> => {
  const response = await fetch("/api/transactions/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ budgetId, rows, commit: false }),
  });

  if (!response.ok) return parseErrorResponse(response);

  return response.json() as Promise<ImportPreviewResponse>;
};

// Commit the import: persist the valid rows via the shared batch path.
export const commitImportTransactions = async (
  budgetId: string,
  rows: RawImportRow[],
): Promise<ImportCommitResponse> => {
  const response = await fetch("/api/transactions/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ budgetId, rows, commit: true }),
  });

  if (!response.ok) return parseErrorResponse(response);

  return response.json() as Promise<ImportCommitResponse>;
};
