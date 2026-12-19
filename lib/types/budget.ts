import type {
  Budget,
  Category,
  Transaction,
  TransactionSplit,
  CategoryType,
  Card,
  CardType,
  PeriodType,
  StrategyType,
  TransactionType,
} from "@prisma/client";
import type {
  CategoryVisibilityChange,
  MonthVisibility,
} from "@/lib/utils/budget-month";
import type { TransactionSplitWithCategory } from "@/lib/types/transaction";

// A category's share of a split parent transaction, as returned by queries
// that `include: { transactionSplits: { include: { transaction: true } } }`
// alongside `categories.transactions` (see lib/api-services/budgets.ts).
// Feeds `SpendingSplit` in lib/utils/spending.ts.
export type CategoryTransactionSplit = TransactionSplit & {
  transaction: Transaction;
};

export type SerializedBudget = Omit<
  Budget,
  "startAt" | "endAt" | "deleted" | "createdAt" | "updatedAt"
> & {
  // API responses serialize Date fields to ISO strings via JSON.stringify/NextResponse.json.
  startAt: string;
  endAt: string | null;
  deleted: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BudgetWithRelations = SerializedBudget & {
  categories: (Category & {
    transactions: Transaction[];
    transactionSplits?: CategoryTransactionSplit[];
    /** Month view of a continuous budget: balance rolled in from earlier months. */
    carry?: number;
    /** Month view of a continuous budget; never `hidden` here. */
    visibility?: MonthVisibility;
  })[];
  /** Income's category tags come with it (see `getIncomeFundsLabel`). */
  transactions: (Transaction & {
    splits?: TransactionSplitWithCategory[];
  })[];
  cards?: (Card & {
    user: {
      id: string;
      name: string;
      firstName: string;
      lastName: string;
    };
  })[];
  // True when this budget is read-only after a downgrade past the free-tier
  // active-budget limit (see lib/utils/entitlements.ts isBudgetLocked).
  locked: boolean;
};

export type BudgetCategoryWithRelations = Category & {
  transactions: Transaction[];
};

export type CategoryTemplate = {
  id: string;
  name: string;
  group: CategoryType;
  createdAt: string;
  updatedAt: string;
};

export type CategoriesByGroup = Record<string, BudgetCategoryWithCategory[]>;

export type GroupColorFunction = (group: CategoryType) => string;
export type GroupLabelFunction = (group: CategoryType) => string;

// Budget create/update payloads (shared by API services and client services)

export interface CreateBudgetData {
  name: string;
  strategy: StrategyType;
  startAt: string;
  endAt: string;
  // If false, we skip auto-creating the default "Main" debit card because
  // the client will (or already does) copy/add at least one debit card.
  shouldCreateDefaultDebitCard?: boolean;
  categoryAllocations?: Array<{
    name: string;
    group: CategoryType;
    allocatedAmount: number;
  }>;
  incomes?: Array<{
    amount: number;
    source: string;
    description?: string;
    isPlanned: boolean;
    frequency: PeriodType;
  }>;
  /** The user's calendar date ("YYYY-MM-DD"), used to date incomes added at creation. */
  localDate?: string;
}

export interface CardToIncludeData {
  name: string;
  lastFourDigits?: string;
  cardType: CardType;
  spendingLimit?: number;
  userId: string;
}

export interface CreateBudgetWithCardsData {
  name: string;
  strategy: StrategyType;
  startAt: string;
  endAt: string;
  categoryAllocations?: Array<{
    name: string;
    group: CategoryType;
    allocatedAmount: number;
  }>;
  incomes?: Array<{
    amount: number;
    source: string;
    description?: string;
    isPlanned: boolean;
    frequency: PeriodType;
  }>;
  cardsToInclude?: CardToIncludeData[];
  /** The user's calendar date ("YYYY-MM-DD"), used to date incomes added at creation. */
  localDate?: string;
}

export interface UpdateBudgetData {
  name?: string;
  strategy?: StrategyType;
  startAt?: string;
  endAt?: string;
  categoryAllocations?: Array<{
    name: string;
    group: CategoryType;
    allocatedAmount: number;
  }>;
}

// Budget categories as returned by /api/budgets/[id]/categories

export type BudgetCategories = (Category & {
  spentAmount: number;
  fundedAmount: number;
  fundedBy: Array<{ id: string; name: string | null; amount: number }>;
  transactions: Array<{
    id: string;
    name: string | null;
    description: string | null;
    amount: number;
    transactionType: TransactionType;
    createdAt: string;
    occurredAt: string | null;
  }>;
})[];

export type BudgetCategoryWithCategory = {
  id: string;
  budgetId: string | null;
  name: string;
  group: string;
  allocatedAmount: number | null;
  spentAmount?: number;
  /** Income tagged to this category (see `calculateCategoryFunding`). */
  fundedAmount?: number;
  /** Each income tagged to this category, with its share. */
  fundedBy?: Array<{ id: string; name: string | null; amount: number }>;
  rollover: boolean;
  /** Month view of a continuous budget: balance rolled in from earlier months. */
  carry?: number;
  /** Month view of a continuous budget: `hidden` ones are left out of the month's list. */
  visibility?: MonthVisibility;
  /** First month of an open-ended hide. */
  hiddenFrom: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deleted: Date | null;
  transactions: Array<{
    id: string;
    name: string | null;
    description: string | null;
    amount: number;
    transactionType: string;
    createdAt: Date;
    occurredAt: Date | null;
  }>;
};

export interface CreateBudgetCategoryData {
  categoryName: string;
  group: CategoryType;
  allocatedAmount: number;
  /** Month viewed when adding, on a continuous budget. */
  month?: string;
}

export interface UpdateBudgetCategoryData {
  allocatedAmount?: number;
  name?: string;
  group?: CategoryType;
  rollover?: boolean;
  /** Needs `month`: hide that month only, hide it and every later month, or show it again. */
  visibility?: CategoryVisibilityChange;
  /** On a continuous budget, `allocatedAmount` is planned for this month only. */
  month?: string;
}

export interface ImportBudgetCategoriesData {
  sourceBudgetId: string;
  categoryIds: string[];
}

export interface ImportBudgetCardsData {
  sourceBudgetId: string;
  cardIds: string[];
}
