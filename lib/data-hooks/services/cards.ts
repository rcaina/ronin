import type { TransactionWithRelations } from "@/lib/types/transaction";
import type {
  Card,
  CreateCardRequest,
  UpdateCardRequest,
  MergeCardsRequest,
} from "@/lib/types/card";

export const getCards = async (
  excludeCardPayments?: boolean,
  budgetId?: string,
  general?: boolean,
  scheduledBefore?: string,
): Promise<Card[]> => {
  const params = new URLSearchParams();
  if (excludeCardPayments) params.append("excludeCardPayments", "true");
  if (budgetId) params.append("budgetId", budgetId);
  if (general) params.append("general", "true");
  if (scheduledBefore) params.append("scheduledBefore", scheduledBefore);

  const url = params.toString()
    ? `/api/cards?${params.toString()}`
    : "/api/cards";
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch cards: ${response.statusText}`);
  }
  return response.json() as Promise<Card[]>;
};

export const getCard = async (
  id: string,
  excludeCardPayments?: boolean,
  month?: string,
  scheduledBefore?: string,
): Promise<Card> => {
  const params = new URLSearchParams();
  if (excludeCardPayments) params.append("excludeCardPayments", "true");
  if (month) params.append("month", month);
  if (scheduledBefore) params.append("scheduledBefore", scheduledBefore);
  const response = await fetch(`/api/cards/${id}?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`Failed to fetch card: ${response.statusText}`);
  }
  return response.json() as Promise<Card>;
};

// Error carrying the HTTP status so callers can branch on it (e.g. 409
// duplicate-card conflicts) instead of parsing the message text.
export class CardApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "CardApiError";
  }
}

// Shared POST flow for the card endpoints. Preserves the status code (and
// server-provided message, when present) so callers can distinguish e.g. a
// 409 duplicate-card conflict from a generic failure.
const postJson = async <T>(
  url: string,
  data: unknown,
  action: string,
): Promise<T> => {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    let message = response.statusText;
    let details: unknown;
    try {
      const body = (await response.json()) as {
        error?: string;
        details?: unknown;
      };
      if (body?.error) message = body.error;
      details = body?.details;
    } catch {
      // Response wasn't JSON — fall back to statusText.
    }
    throw new CardApiError(
      `Failed to ${action}: ${message}`,
      response.status,
      details,
    );
  }
  return response.json() as Promise<T>;
};

export const createCard = async (data: CreateCardRequest): Promise<Card> =>
  postJson<Card>("/api/cards", data, "create card");

export const updateCard = async (
  id: string,
  data: UpdateCardRequest,
): Promise<Card> => {
  const response = await fetch(`/api/cards/${id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    throw new Error(`Failed to update card: ${response.statusText}`);
  }
  return response.json() as Promise<Card>;
};

export const mergeCards = async (data: MergeCardsRequest): Promise<Card> =>
  postJson<Card>("/api/cards/merge", data, "merge cards");

export const deleteCard = async (id: string): Promise<void> => {
  const response = await fetch(`/api/cards/${id}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    throw new Error(`Failed to delete card: ${response.statusText}`);
  }
};

export const getCardTransactions = async (
  id: string,
  month?: string,
): Promise<TransactionWithRelations[]> => {
  const response = await fetch(
    `/api/cards/${id}/transactions${month ? `?month=${month}` : ""}`,
  );
  if (!response.ok) {
    throw new Error(
      `Failed to fetch card transactions: ${response.statusText}`,
    );
  }
  return response.json() as Promise<TransactionWithRelations[]>;
};
