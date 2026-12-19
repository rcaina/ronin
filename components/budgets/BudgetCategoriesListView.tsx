"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronRight, Plus, ArrowRight } from "lucide-react";
import { toast } from "react-hot-toast";
import AddBudgetCategoryForm from "./AddBudgetCategoryForm";
import HideCategoryButton from "./HideCategoryButton";
import type { MonthKey } from "@/lib/utils/budget-month";
import DescriptionTooltip from "@/components/DescriptionTooltip";
import MissingDateWarning from "@/components/transactions/MissingDateWarning";
import {
  useBudgetCategories,
  useCreateBudgetCategory,
} from "@/lib/data-hooks/budgets/useBudgetCategories";
import type { BudgetCategoryWithCategory } from "@/lib/types/budget";
import type {
  CategoriesByGroup,
  GroupColorFunction,
  GroupLabelFunction,
} from "@/lib/types/budget";
import { TransactionType, CategoryType } from "@prisma/client";
import {
  formatCurrency,
  formatDateUTC,
  pressable,
  roundToCents,
} from "@/lib/utils";
import {
  calculateCategoryAvailable,
  getCategoryStatus,
  getTransactionDate,
} from "@/lib/utils/spending";
import ScheduledBadge from "@/components/transactions/ScheduledBadge";

interface BudgetCategoriesListViewProps {
  budgetId: string;
  getGroupColor: GroupColorFunction;
  getGroupLabel: GroupLabelFunction;
  budgetCategories?: BudgetCategoryWithCategory[];
  /** Set on a continuous budget: hiding applies to this month. */
  month?: MonthKey;
}

export default function BudgetCategoriesListView({
  budgetId,
  getGroupColor,
  getGroupLabel,
  budgetCategories: propBudgetCategories,
  month,
}: BudgetCategoriesListViewProps) {
  const router = useRouter();
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    new Set(),
  );
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [activeGroup, setActiveGroup] = useState<CategoryType | null>(null);
  // Track which groups are expanded/collapsed (for mobile accordion)
  const [expandedGroups, setExpandedGroups] = useState<Set<CategoryType>>(
    new Set(Object.values(CategoryType)), // All groups expanded by default
  );
  const [isMobile, setIsMobile] = useState(false);
  const createBudgetCategoryMutation = useCreateBudgetCategory();

  // Detect mobile viewport
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth < 640); // sm breakpoint
    };

    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  // Define the three main category groups using the enum values
  const mainGroups = Object.values(CategoryType);

  // Use prop data if provided, otherwise fall back to hook data
  const { data: hookBudgetCategories } = useBudgetCategories(budgetId);
  const budgetCategories = propBudgetCategories ?? hookBudgetCategories;

  // Ensure all main groups are present in categoriesByGroup, even if empty
  const displayCategoriesByGroup = mainGroups.reduce((acc, group) => {
    acc[group] =
      budgetCategories?.filter(
        (category: BudgetCategoryWithCategory) => category.group === group,
      ) ?? [];
    return acc;
  }, {} as CategoriesByGroup);

  const toggleExpanded = (categoryId: string) => {
    const newExpanded = new Set(expandedCategories);
    if (newExpanded.has(categoryId)) {
      newExpanded.delete(categoryId);
    } else {
      newExpanded.add(categoryId);
    }
    setExpandedCategories(newExpanded);
  };

  const toggleGroupExpanded = (group: CategoryType) => {
    const newExpanded = new Set(expandedGroups);
    if (newExpanded.has(group)) {
      newExpanded.delete(group);
    } else {
      newExpanded.add(group);
    }
    setExpandedGroups(newExpanded);
  };

  const handleStartAddCategory = (group: CategoryType) => {
    setIsAddingCategory(true);
    setActiveGroup(group);
  };

  const handleCancelAddCategory = () => {
    setIsAddingCategory(false);
    setActiveGroup(null);
  };

  const handleSubmitAddCategory = async (data: {
    categoryName: string;
    allocatedAmount: number;
  }) => {
    try {
      await createBudgetCategoryMutation.mutateAsync({
        budgetId,
        data: {
          categoryName: data.categoryName,
          group: activeGroup!,
          allocatedAmount: data.allocatedAmount,
        },
      });

      handleCancelAddCategory();
      toast.success("Budget category added successfully!");
    } catch (error) {
      console.error("Failed to add budget category:", error);
      toast.error("Failed to add budget category. Please try again.");
    }
  };

  const handleViewAllTransactions = (categoryId: string) => {
    router.push(
      `/budgets/${budgetId}/transactions?category=${categoryId}${month ? `&month=${encodeURIComponent(month)}` : ""}`,
    );
  };

  return (
    <div className="h-full w-full">
      <div className="pr-2">
        {Object.entries(displayCategoriesByGroup).map(
          ([group, categories], index) => {
            const groupType = group as CategoryType;
            const isGroupExpanded = expandedGroups.has(groupType);
            const isLastGroup =
              index === Object.entries(displayCategoriesByGroup).length - 1;

            return (
              <div
                key={group}
                className={`${isGroupExpanded ? "space-y-2" : "space-y-0"} ${!isLastGroup ? (isGroupExpanded ? "mb-2" : "mb-0") : ""} sm:space-y-2 ${!isLastGroup ? "sm:mb-2" : ""}`}
              >
                {/* Group Header */}
                <div
                  className={`flex items-center justify-between rounded-lg p-3 text-white sm:p-4 ${getGroupColor(groupType)}`}
                >
                  <div
                    className="flex flex-1 cursor-pointer items-center space-x-2 sm:cursor-default sm:space-x-3"
                    {...(isMobile && {
                      ...pressable(() => toggleGroupExpanded(groupType)),
                      "aria-expanded": isGroupExpanded,
                    })}
                  >
                    {/* Mobile collapse/expand chevron */}
                    <ChevronDown
                      className={`h-4 w-4 text-white/80 transition-transform duration-200 sm:hidden ${
                        isGroupExpanded ? "rotate-0" : "-rotate-90"
                      }`}
                    />
                    <div className="h-3 w-3 rounded-full bg-white/20"></div>
                    <h3 className="font-medium text-white">
                      {getGroupLabel(groupType)}
                    </h3>
                    <span className="text-sm text-white/80">
                      ({categories?.length || 0})
                    </span>
                  </div>
                  <div className="flex items-center">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleStartAddCategory(groupType);
                      }}
                      className="tap-target rounded p-1 text-white/80 transition-colors hover:bg-white/20 hover:text-white"
                      title="Add category to this group"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Add Category Form - inline within group */}
                {isAddingCategory && activeGroup === group && (
                  <div
                    className={`ml-4 sm:ml-8 ${!isGroupExpanded ? "hidden sm:block" : ""}`}
                  >
                    <AddBudgetCategoryForm
                      onSubmit={handleSubmitAddCategory}
                      onCancel={handleCancelAddCategory}
                      isLoading={createBudgetCategoryMutation.isPending}
                      group={groupType}
                      existingCategoryNames={(categories ?? []).map(
                        (category: BudgetCategoryWithCategory) => category.name,
                      )}
                    />
                  </div>
                )}

                {/* Categories in this group */}
                <div className={`${!isGroupExpanded ? "hidden sm:block" : ""}`}>
                  {categories && categories.length > 0 ? (
                    categories.map((budgetCategory) => {
                      const isExpanded = expandedCategories.has(
                        budgetCategory.id,
                      );
                      const transactions = budgetCategory.transactions ?? [];
                      const spent = roundToCents(
                        budgetCategory.spentAmount ?? 0,
                      );
                      const carry = budgetCategory.carry ?? 0;
                      const funded = budgetCategory.fundedAmount ?? 0;
                      const available =
                        calculateCategoryAvailable(budgetCategory);
                      const remaining = roundToCents(available - spent);
                      const percentage = roundToCents(
                        available > 0 ? (spent / available) * 100 : 0,
                      );
                      const status = getCategoryStatus(spent, available);

                      return (
                        <div key={budgetCategory.id} className="space-y-2">
                          {/* Category Row */}
                          <div
                            className="flex cursor-pointer items-center justify-between rounded-lg bg-gray-50 p-3 transition-colors hover:bg-gray-100 sm:p-4"
                            {...pressable(() =>
                              toggleExpanded(budgetCategory.id),
                            )}
                            aria-expanded={isExpanded}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center space-x-2 sm:space-x-3">
                                <div
                                  className={`h-3 w-3 rounded-full ${getGroupColor(
                                    group as CategoryType,
                                  )}`}
                                ></div>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:space-x-2">
                                    <p className="break-words font-medium text-gray-900">
                                      {budgetCategory.name}
                                      {budgetCategory.visibility ===
                                        "shown-hidden" && (
                                        <span className="mt-1 block w-fit rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700">
                                          Hidden
                                        </span>
                                      )}
                                    </p>
                                    <span className="text-sm text-gray-500">
                                      ({getGroupLabel(group as CategoryType)})
                                    </span>
                                  </div>
                                  <div className="mt-2 space-y-2">
                                    <div className="flex flex-col gap-1 text-sm text-gray-500 sm:flex-row sm:items-center sm:space-x-4">
                                      <span>
                                        Allocated:{" "}
                                        {formatCurrency(
                                          budgetCategory.allocatedAmount ?? 0,
                                        )}
                                      </span>
                                      <span>
                                        Spent: {formatCurrency(spent)}
                                      </span>
                                      {carry !== 0 && (
                                        <span>
                                          Carried: {carry > 0 ? "+" : "-"}
                                          {formatCurrency(Math.abs(carry))}
                                        </span>
                                      )}
                                      {funded > 0 && (
                                        <span>
                                          Income: +{formatCurrency(funded)}
                                        </span>
                                      )}
                                      <span
                                        className={
                                          remaining >= 0
                                            ? "text-gray-500"
                                            : "text-red-500"
                                        }
                                      >
                                        Remaining: {formatCurrency(remaining)}
                                      </span>
                                    </div>
                                    <div className="h-2 w-full rounded-full bg-gray-200">
                                      <div
                                        className={`h-2 rounded-full transition-all duration-300 ${
                                          status === "full"
                                            ? "bg-green-500"
                                            : status === "over"
                                              ? "bg-red-500"
                                              : "bg-secondary"
                                        }`}
                                        style={{
                                          width: `${status === "over" ? 100 : Math.min(percentage, 100)}%`,
                                        }}
                                      ></div>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                            <div className="ml-2 flex items-center space-x-2 sm:space-x-4">
                              {month && (
                                <HideCategoryButton
                                  budgetId={budgetId}
                                  category={budgetCategory}
                                  month={month}
                                  className="hover:bg-gray-200"
                                />
                              )}
                              <div className="text-right">
                                <p
                                  className={`font-medium ${
                                    remaining < 0
                                      ? "text-red-600"
                                      : "text-gray-900"
                                  }`}
                                >
                                  {formatCurrency(spent)}
                                </p>
                                <p className="text-sm text-gray-500">
                                  of {formatCurrency(available)}
                                </p>
                              </div>
                              {transactions.length > 0 && (
                                <div className="flex items-center">
                                  {isExpanded ? (
                                    <ChevronDown className="h-5 w-5 text-gray-400" />
                                  ) : (
                                    <ChevronRight className="h-5 w-5 text-gray-400" />
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Expanded Transactions */}
                          {isExpanded && (
                            <div className="ml-4 space-y-2 sm:ml-8">
                              {transactions.length === 0 ? (
                                <div className="rounded-lg bg-surface-muted p-3 text-center text-sm text-gray-500 sm:p-4">
                                  No transactions in this category
                                </div>
                              ) : (
                                <>
                                  {transactions
                                    .slice(0, 3)
                                    .map((transaction) => (
                                      <div
                                        key={transaction.id}
                                        className="flex items-center justify-between rounded-lg border border-blue-100 bg-blue-50 p-2 sm:p-3"
                                      >
                                        <div className="min-w-0 flex-1">
                                          <div className="flex items-center space-x-2">
                                            <p className="truncate font-medium text-gray-900">
                                              {transaction.name ??
                                                "Unnamed transaction"}
                                            </p>
                                            {transaction.description && (
                                              <DescriptionTooltip
                                                description={
                                                  transaction.description
                                                }
                                              />
                                            )}
                                          </div>
                                          <p
                                            className="inline-flex items-center gap-1 text-sm text-gray-500"
                                            suppressHydrationWarning
                                          >
                                            {formatDateUTC(
                                              getTransactionDate(transaction),
                                            )}
                                            {!transaction.occurredAt && (
                                              <MissingDateWarning />
                                            )}
                                            <ScheduledBadge
                                              transaction={transaction}
                                            />
                                          </p>
                                        </div>
                                        <div className="ml-2 flex-shrink-0 text-right">
                                          <p
                                            className={`font-medium ${transaction.transactionType === TransactionType.RETURN ? "text-green-600" : "text-gray-900"}`}
                                          >
                                            {transaction.transactionType ===
                                            TransactionType.RETURN
                                              ? "+"
                                              : ""}
                                            {formatCurrency(
                                              Math.abs(transaction.amount),
                                            )}
                                          </p>
                                        </div>
                                      </div>
                                    ))}
                                  <div className="flex justify-end">
                                    <button
                                      onClick={() =>
                                        handleViewAllTransactions(
                                          budgetCategory.id,
                                        )
                                      }
                                      className="flex items-center space-x-1 text-xs text-blue-600 transition-colors hover:text-blue-800 hover:underline"
                                      title={`View all ${transactions.length} transactions for ${budgetCategory.name}`}
                                    >
                                      <span>View all transactions</span>
                                      <ArrowRight className="h-3 w-3" />
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    /* Empty state for group with no categories */
                    <div className="ml-4 rounded-lg bg-gray-50 p-3 text-center text-sm text-gray-500 sm:ml-8 sm:p-4">
                      <p>No categories in this group yet</p>
                      <p>Click the + button above to add one</p>
                    </div>
                  )}
                </div>
              </div>
            );
          },
        )}
      </div>
    </div>
  );
}
