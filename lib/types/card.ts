import type { CardType } from "@prisma/client";

/** Card shape returned by the /api/cards endpoints (dates serialized, amountSpent computed). */
export interface Card {
  id: string;
  name: string;
  lastFourDigits?: string | null;
  cardType: CardType;
  amountSpent?: number;
  /** Net of every transaction, payments included; amountSpent may cover only one month. */
  balance: number;
  spendingLimit?: number;
  userId: string;
  /** null for general (template) cards; set for cards that belong to a budget. */
  budgetId?: string | null;
  defaultCardId?: string | null;
  user: {
    id: string;
    name: string;
    firstName: string;
    lastName: string;
  };
  deleted?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCardRequest {
  name: string;
  lastFourDigits?: string;
  cardType: CardType;
  spendingLimit?: number;
  userId: string;
  budgetId?: string;
}

export interface UpdateCardRequest {
  name?: string;
  lastFourDigits?: string;
  cardType?: CardType;
  spendingLimit?: number;
  budgetId?: string;
  userId?: string;
}

export interface MergeCardsRequest {
  sourceIds: string[];
  targetId: string;
  deleteCollapsedTransfers?: boolean;
}

/** `details` of the 409 a merge returns when it would put both legs of card payments on one card. */
export interface CollapsedTransfersDetails {
  collapsedTransfers: number;
}
