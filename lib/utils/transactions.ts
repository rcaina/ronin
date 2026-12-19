import { CardType, TransactionType } from "@prisma/client";
import type { TransactionWithRelations } from "@/lib/types/transaction";

export interface TransactionAmountDisplay {
  /** "+" for money coming into the card, "-" for money going out */
  prefix: "+" | "-";
  /** Tailwind text color class matching the prefix */
  colorClass: string;
}

/** INCOME and RETURN bring money in; rows show them as "+" in green. */
export const isMoneyIn = (transactionType: TransactionType): boolean =>
  transactionType === TransactionType.INCOME ||
  transactionType === TransactionType.RETURN;

/**
 * Sign and color for a transaction amount, by what it does to the card it
 * sits on (`cardType` is null when it has no card):
 * - green "+": money or credit comes back (INCOME, RETURN, and a
 *   CARD_PAYMENT landing on a credit card)
 * - red "-": a credit card charge, which uses up available credit
 * - neutral "-": cash leaving a debit/cash card or no card (purchases and
 *   the paying side of a CARD_PAYMENT)
 * A negative stored amount flips the direction.
 */
export const getCardTransactionDisplay = (
  transactionType: TransactionType,
  cardType: CardType | null | undefined,
  amount = 0,
): TransactionAmountDisplay => {
  const isCredit =
    cardType === CardType.CREDIT || cardType === CardType.BUSINESS_CREDIT;

  const moneyIn =
    isMoneyIn(transactionType) ||
    (transactionType === TransactionType.CARD_PAYMENT && isCredit);

  if (moneyIn !== amount < 0) {
    return { prefix: "+", colorClass: "text-green-600" };
  }
  return {
    prefix: "-",
    colorClass: isCredit ? "text-red-600" : "text-gray-900",
  };
};

const CANNOT_UNDO = "This action cannot be undone.";

/** Delete confirmation copy for one transaction; the modal fills in `{itemName}`. */
export const getDeleteTransactionMessage = (
  transaction?: Pick<
    TransactionWithRelations,
    "transactionType" | "splits"
  > | null,
): string => {
  if (transaction?.transactionType === TransactionType.CARD_PAYMENT) {
    return `This will delete the card payment '{itemName}' from both cards. ${CANNOT_UNDO}`;
  }
  const splitCount = transaction?.splits?.length ?? 0;
  return splitCount > 0
    ? `This will delete the transaction '{itemName}' and its ${splitCount} category splits. ${CANNOT_UNDO}`
    : `Are you sure you want to delete the transaction '{itemName}'? ${CANNOT_UNDO}`;
};

/** Bulk delete confirmation copy; warns when a selected card payment takes its other card's side with it. */
export const getBulkDeleteMessage = (
  selectedIds: Iterable<string>,
  transactions: Array<Pick<TransactionWithRelations, "id" | "transactionType">>,
): string => {
  const selected = new Set(selectedIds);
  const hasCardPayment = transactions.some(
    (t) =>
      selected.has(t.id) && t.transactionType === TransactionType.CARD_PAYMENT,
  );
  return `Are you sure you want to delete {itemName}?${
    hasCardPayment ? " Card payments are also deleted from the other card." : ""
  } ${CANNOT_UNDO}`;
};

/** Ids to send for a bulk delete: one per card payment, since deleting either half removes both. */
export const idsToDelete = (
  selectedIds: Iterable<string>,
  transactions: Array<
    Pick<
      TransactionWithRelations,
      "id" | "transactionType" | "linkedTransactionId"
    >
  >,
): string[] => {
  const selected = new Set(selectedIds);
  // The server cascades only between two card payments, so a half of another type stays its own id.
  const cardPaymentIds = new Set(
    transactions
      .filter((t) => t.transactionType === TransactionType.CARD_PAYMENT)
      .map((t) => t.id),
  );
  // Pair halves by a link on either side, since older payments may carry only one.
  const partnerOf = new Map<string, string>();
  for (const t of transactions) {
    const partnerId = t.linkedTransactionId;
    if (
      partnerId &&
      cardPaymentIds.has(t.id) &&
      cardPaymentIds.has(partnerId) &&
      selected.has(t.id) &&
      selected.has(partnerId)
    ) {
      partnerOf.set(t.id, partnerId);
      partnerOf.set(partnerId, t.id);
    }
  }
  return [...selected].filter((id) => {
    const partnerId = partnerOf.get(id);
    return !partnerId || id < partnerId;
  });
};

/**
 * Badge classes for the "Split" indicator shown where a category badge would
 * otherwise go for a split transaction (categoryId is null, amount is spread
 * across `splits`). Uses the accent tint (same idiom as the "Income" chip on
 * the per-budget transactions page) since it isn't a real category.
 */
export const SPLIT_BADGE_CLASSES = "bg-accent text-primary";

/** Label for the split badge, e.g. "Split · 3 categories". */
export const getSplitBadgeLabel = (splitCount: number): string =>
  `Split · ${splitCount} categor${splitCount === 1 ? "y" : "ies"}`;

/** Label for income tagged to categories, e.g. "Funds Allowance" or "Funds 2 categories". */
export const getIncomeFundsLabel = (
  splits: Array<{ category?: { name: string } | null }>,
): string =>
  splits.length === 1 && splits[0]?.category
    ? `Funds ${splits[0].category.name}`
    : `Funds ${splits.length} categories`;

/**
 * Badge classes for the small "Recurring" indicator shown next to a
 * transaction that was auto-posted by the recurring-transactions engine
 * (`transaction.recurringTransactionId` set — see
 * lib/api-services/recurring.ts). Secondary tint since it's metadata about
 * the transaction's origin, not a category or status.
 */
export const RECURRING_BADGE_CLASSES = "bg-secondary-50 text-secondary-700";

/** Transaction types in the order the type filter lists them. */
export const TRANSACTION_TYPE_OPTIONS: Array<{
  value: TransactionType;
  label: string;
}> = [
  { value: TransactionType.REGULAR, label: "Purchases" },
  { value: TransactionType.RETURN, label: "Returns" },
  { value: TransactionType.INCOME, label: "Income" },
  { value: TransactionType.CARD_PAYMENT, label: "Card payments" },
];

export const ALL_TRANSACTION_TYPES = TRANSACTION_TYPE_OPTIONS.map(
  (option) => option.value,
);

/** Reads the comma-separated `kinds` URL param; every type when absent or invalid. */
export const parseTransactionTypesParam = (
  value: string | null,
): TransactionType[] => {
  const requested = new Set(value?.split(","));
  const types = ALL_TRANSACTION_TYPES.filter((type) => requested.has(type));
  return types.length > 0 ? types : ALL_TRANSACTION_TYPES;
};

/** Adds or removes `type`, never leaving the selection empty. */
export const toggleTransactionType = (
  types: TransactionType[],
  type: TransactionType,
): TransactionType[] => {
  if (!types.includes(type)) {
    return ALL_TRANSACTION_TYPES.filter((t) => t === type || types.includes(t));
  }
  return types.length > 1 ? types.filter((t) => t !== type) : types;
};

export const isEveryTransactionType = (types: TransactionType[]): boolean =>
  types.length === ALL_TRANSACTION_TYPES.length;

export interface TransactionFilters {
  /** Free-text search across name, description, category and amount. */
  searchTerm: string;
  /** Default category id, or "all". */
  selectedCategory: string;
  /** Budget id, "all", or "no-budget". */
  selectedBudget: string;
  /** Card id, "all", or "no-card". */
  selectedCard: string;
  /** ISO date string (inclusive lower bound) or "". */
  startDate: string;
  /** ISO date string (inclusive upper bound) or "". */
  endDate: string;
  /** Types to show; every type means no type filter. */
  transactionTypes: TransactionType[];
}

/**
 * Whether a transaction passes the active transaction-list filters. Shared by
 * the page's stats and the visible-rows computations so they stay in sync.
 */
export const matchesTransactionFilters = (
  transaction: TransactionWithRelations,
  filters: TransactionFilters,
): boolean => {
  const {
    searchTerm,
    selectedCategory,
    selectedBudget,
    selectedCard,
    startDate,
    endDate,
    transactionTypes,
  } = filters;

  const searchLower = searchTerm.toLowerCase();
  const matchesSearch =
    (transaction.name?.toLowerCase().includes(searchLower) ?? false) ||
    (transaction.description?.toLowerCase().includes(searchLower) ?? false) ||
    (transaction.category?.name?.toLowerCase().includes(searchLower) ??
      false) ||
    // Amount search - convert amount to string and search
    Math.abs(transaction.amount)
      .toString()
      .includes(searchTerm.replace(/[^0-9.]/g, "")) ||
    // Also search formatted amount (e.g., "100.50" matches "100.5")
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    })
      .format(transaction.amount)
      .toLowerCase()
      .includes(searchLower);

  // Category filter - match by default category ID, on either the
  // transaction's own category or (for split transactions) any of its splits'
  // categories.
  const matchesCategory =
    selectedCategory === "all" ||
    (!!transaction.category &&
      "defaultCategoryId" in transaction.category &&
      transaction.category.defaultCategoryId === selectedCategory) ||
    (transaction.splits?.some(
      (split) => split.category.defaultCategoryId === selectedCategory,
    ) ??
      false);

  // Budget filter
  const matchesBudget =
    selectedBudget === "all" ||
    transaction.Budget?.id === selectedBudget ||
    (selectedBudget === "no-budget" && !transaction.Budget);

  // Card filter
  const matchesCard =
    selectedCard === "all" ||
    (selectedCard === "no-card" && !transaction.cardId) ||
    transaction.cardId === selectedCard;

  // Date range filter
  const matchesDateRange = (() => {
    if (!startDate && !endDate) return true;

    const transactionDate = transaction.occurredAt
      ? new Date(transaction.occurredAt)
      : new Date(transaction.createdAt);
    const start = startDate ? new Date(startDate) : null;
    const end = endDate ? new Date(endDate) : null;

    if (start && end) {
      return transactionDate >= start && transactionDate <= end;
    } else if (start) {
      return transactionDate >= start;
    } else if (end) {
      return transactionDate <= end;
    }
    return true;
  })();

  return (
    matchesSearch &&
    !!matchesCategory &&
    matchesBudget &&
    matchesCard &&
    matchesDateRange &&
    transactionTypes.includes(transaction.transactionType)
  );
};
