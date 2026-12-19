"use client";

import { Edit, Trash2, GripVertical, ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "react-hot-toast";
import {
  useUpdateBudgetCategory,
  useDeleteBudgetCategory,
} from "@/lib/data-hooks/budgets/useBudgetCategories";
import type { BudgetCategoryWithCategory } from "@/lib/types/budget";
import { useState } from "react";
import DeleteConfirmationModal from "@/components/DeleteConfirmationModal";
import type { GroupColorFunction } from "@/lib/types/budget";
import { TransactionType } from "@prisma/client";
import { formatCurrency, formatDateUTC, roundToCents } from "@/lib/utils";
import {
  calculateCategoryAvailable,
  getCategoryStatus,
  getTransactionDate,
} from "@/lib/utils/spending";
import Button from "@/components/Button";
import ToggleRow from "@/components/settings/ToggleRow";
import { formatMonthLabel, type MonthKey } from "@/lib/utils/budget-month";
import HideCategoryButton from "./HideCategoryButton";

interface BudgetCategoryCardProps {
  budgetCategory: BudgetCategoryWithCategory;
  budgetId: string;
  /** Set on a continuous budget: the planned amount is saved for this month only. */
  month?: MonthKey;
  getGroupColor: GroupColorFunction;
}

export default function BudgetCategoryCard({
  budgetCategory,
  budgetId,
  month,
}: BudgetCategoryCardProps) {
  const router = useRouter();
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(
    null,
  );
  const [editingAmount, setEditingAmount] = useState<string | number>(0);
  const [amountChanged, setAmountChanged] = useState(false);
  const [editingName, setEditingName] = useState<string>("");
  const [editingRollover, setEditingRollover] = useState(false);
  const [categoryToDelete, setCategoryToDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [isTransactionsExpanded, setIsTransactionsExpanded] = useState(false);

  const updateBudgetCategoryMutation = useUpdateBudgetCategory();
  const deleteBudgetCategoryMutation = useDeleteBudgetCategory();

  // Server-computed, so split legs count (their parent has no categoryId).
  const categorySpent = roundToCents(budgetCategory.spentAmount ?? 0);
  const carry = budgetCategory.carry ?? 0;
  const fundedBy = budgetCategory.fundedBy ?? [];
  const available = calculateCategoryAvailable(budgetCategory);
  const categoryRemaining = roundToCents(available - categorySpent);
  const categoryPercentage =
    available > 0 ? roundToCents((categorySpent / available) * 100) : 0;
  const categoryStatus = getCategoryStatus(categorySpent, available);

  const handleStartEditCategory = () => {
    setEditingCategoryId(budgetCategory.id);
    setEditingAmount(budgetCategory.allocatedAmount ?? 0);
    setAmountChanged(false);
    setEditingName(budgetCategory.name);
    setEditingRollover(budgetCategory.rollover);
  };

  const handleCancelEditCategory = () => {
    setEditingCategoryId(null);
    setEditingAmount(0);
    setEditingName("");
  };

  const handleSaveCategory = async () => {
    if (!editingCategoryId) return;

    // Parse the amount to a valid number
    const amount =
      typeof editingAmount === "string"
        ? parseFloat(editingAmount) || 0
        : editingAmount;

    try {
      await updateBudgetCategoryMutation.mutateAsync({
        budgetId: budgetId,
        categoryId: editingCategoryId,
        data: {
          // A hidden month shows 0 planned; only send the amount when edited so a rename keeps the kept plan.
          ...(amountChanged && { allocatedAmount: amount }),
          name: editingName,
          month,
          ...(month && { rollover: editingRollover }),
        },
      });

      setEditingCategoryId(null);
      setEditingAmount(0);
      setEditingName("");
      toast.success("Budget category updated successfully!");
    } catch (error) {
      console.error("Failed to update budget category:", error);
      toast.error("Failed to update budget category. Please try again.");
    }
  };

  const handleDeleteCategory = () => {
    setCategoryToDelete({
      id: budgetCategory.id,
      name: budgetCategory.name,
    });
  };

  const handleConfirmDelete = async () => {
    if (!categoryToDelete) return;

    try {
      await deleteBudgetCategoryMutation.mutateAsync({
        budgetId: budgetId,
        categoryId: categoryToDelete.id,
      });
      setCategoryToDelete(null);
      toast.success("Budget category deleted successfully!");
    } catch (error) {
      console.error("Failed to delete budget category:", error);
      toast.error("Failed to delete budget category. Please try again.");
    }
  };

  const handleCancelDelete = () => {
    setCategoryToDelete(null);
  };

  const handleViewAllTransactions = () => {
    router.push(
      `/budgets/${budgetId}/transactions?category=${budgetCategory.id}${month ? `&month=${month}` : ""}`,
    );
  };

  return (
    <>
      <div
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", budgetCategory.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        className={`group relative cursor-grab overflow-hidden rounded-2xl border p-4 shadow-card transition-all duration-200 ease-out active:cursor-grabbing ${
          editingCategoryId === budgetCategory.id
            ? "border-secondary-300 bg-secondary-50"
            : "border-gray-200/70 bg-surface-card hover:border-gray-300/80"
        }`}
      >
        {/* Drag Handle */}
        <div
          className="absolute left-2 top-2 opacity-0 transition-opacity group-hover:opacity-100"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <GripVertical className="h-4 w-4 text-gray-400" />
        </div>

        <div className="mb-3 flex items-center justify-between">
          {editingCategoryId === budgetCategory.id ? (
            <div className="flex items-center space-x-2">
              <input
                type="text"
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                className="rounded-xl border border-gray-300 px-2 py-1 text-base font-semibold text-gray-900 focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary"
                placeholder="Category name"
              />
            </div>
          ) : (
            <h3 className="min-w-0 break-words text-base font-semibold text-gray-900">
              {budgetCategory.name}
              {budgetCategory.visibility === "shown-hidden" && (
                <span className="mt-1 block w-fit rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700">
                  Hidden
                </span>
              )}
            </h3>
          )}
          <div className="flex items-center space-x-2">
            {/* Action Icons - Only visible on hover when not editing */}
            {editingCategoryId !== budgetCategory.id && (
              <div className="flex items-center space-x-1 opacity-100 transition-opacity lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100">
                <button
                  onClick={handleStartEditCategory}
                  className="tap-target rounded-lg p-1.5 text-gray-400 transition-colors duration-200 hover:bg-gray-100 hover:text-gray-600"
                  title="Edit category"
                >
                  <Edit className="h-4 w-4" />
                </button>
                {month && (
                  <HideCategoryButton
                    budgetId={budgetId}
                    category={budgetCategory}
                    month={month}
                  />
                )}
                <button
                  onClick={handleDeleteCategory}
                  className="tap-target rounded-lg p-1.5 text-gray-400 transition-colors duration-200 hover:bg-red-50 hover:text-red-600"
                  title="Delete category"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            )}
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                categoryStatus === "full"
                  ? "bg-green-50 text-green-700"
                  : categoryStatus === "over"
                    ? "bg-red-50 text-red-700"
                    : "bg-secondary-100 text-secondary-800"
              }`}
            >
              {available <= 0 && categoryStatus === "over"
                ? "Over"
                : `${categoryPercentage.toFixed(0)}%`}
            </span>
          </div>
        </div>

        <div className="space-y-2">
          {editingCategoryId === budgetCategory.id ? (
            <div className="flex items-center justify-between text-xs">
              <span className="text-gray-500">
                {month ? `Planned for ${formatMonthLabel(month)}` : "Allocated"}
              </span>
              <div className="flex items-center space-x-1">
                <span className="text-sm text-gray-500">$</span>
                <input
                  type="text"
                  value={
                    typeof editingAmount === "number"
                      ? editingAmount === 0
                        ? ""
                        : String(editingAmount)
                      : editingAmount
                  }
                  onChange={(e) => {
                    const value = e.target.value;
                    // Allow digits and one period for decimals
                    if (value === "" || /^\d*\.?\d*$/.test(value)) {
                      setEditingAmount(value);
                      setAmountChanged(true);
                    }
                  }}
                  className="w-20 rounded-lg border border-gray-300 px-1 py-0.5 text-right text-sm tabular-nums focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary"
                />
              </div>
            </div>
          ) : null}
          {editingCategoryId === budgetCategory.id && month ? (
            <ToggleRow
              label="Roll over"
              description="Carry what's left, or what's overspent, into next month."
              checked={editingRollover}
              disabled={updateBudgetCategoryMutation.isPending}
              onChange={() => setEditingRollover((value) => !value)}
            />
          ) : null}
          {editingCategoryId !== budgetCategory.id && (
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate text-gray-500">
                <span className="font-medium tabular-nums text-gray-900">
                  {formatCurrency(categorySpent)}
                </span>{" "}
                spent of {formatCurrency(available)}
              </span>
              <span
                className={`flex-shrink-0 font-medium tabular-nums ${
                  categoryRemaining >= 0 ? "text-gray-500" : "text-red-600"
                }`}
              >
                {categoryRemaining >= 0
                  ? `${formatCurrency(categoryRemaining)} left`
                  : `${formatCurrency(Math.abs(categoryRemaining))} over`}
              </span>
            </div>
          )}
          {carry !== 0 && editingCategoryId !== budgetCategory.id && (
            <p
              className={`text-xs tabular-nums ${carry > 0 ? "text-green-600" : "text-red-600"}`}
            >
              Carried {carry > 0 ? "+" : "-"}
              {formatCurrency(Math.abs(carry))}
            </p>
          )}
          {fundedBy.length > 0 && editingCategoryId !== budgetCategory.id && (
            <div className="text-xs">
              <p className="text-gray-500">Funded by</p>
              <ul>
                {fundedBy.map((income) => (
                  <li
                    key={income.id}
                    className="flex items-baseline justify-between gap-2"
                  >
                    <span className="truncate text-gray-700">
                      {income.name ?? "Income"}
                    </span>
                    <span className="flex-shrink-0 tabular-nums text-green-600">
                      +{formatCurrency(income.amount)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100">
            <div
              className={`h-2 rounded-full transition-all duration-500 ease-out ${
                categoryStatus === "full"
                  ? "bg-green-500"
                  : categoryStatus === "over"
                    ? "bg-red-500"
                    : "bg-secondary"
              }`}
              style={{
                width: `${categoryStatus === "over" ? 100 : Math.min(categoryPercentage, 100)}%`,
              }}
            ></div>
          </div>
        </div>

        {/* Edit Mode Action Buttons */}
        {editingCategoryId === budgetCategory.id && (
          <div className="mt-3 flex justify-end gap-2 border-t pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleCancelEditCategory}
              disabled={updateBudgetCategoryMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveCategory}
              isLoading={updateBudgetCategoryMutation.isPending}
            >
              Save
            </Button>
          </div>
        )}

        {/* Transactions — collapsed by default to keep cards uniform */}
        {budgetCategory.transactions &&
          budgetCategory.transactions.length > 0 &&
          editingCategoryId !== budgetCategory.id && (
            <div className="mt-3 border-t border-gray-100 pt-1.5">
              <button
                onClick={() =>
                  setIsTransactionsExpanded(!isTransactionsExpanded)
                }
                className="flex w-full items-center justify-between rounded-lg py-1 text-xs font-medium text-gray-500 transition-colors duration-200 hover:text-gray-700"
                title={
                  isTransactionsExpanded
                    ? "Hide transactions"
                    : "Show recent transactions"
                }
              >
                <span className="tabular-nums">
                  {budgetCategory.transactions.length} transaction
                  {budgetCategory.transactions.length !== 1 ? "s" : ""}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-200 ${
                    isTransactionsExpanded ? "rotate-180" : ""
                  }`}
                />
              </button>
              {isTransactionsExpanded && (
                <div className="mt-1.5 space-y-1.5">
                  {budgetCategory.transactions
                    .slice(0, 3)
                    .map((transaction) => (
                      <div
                        key={transaction.id}
                        className="flex items-center justify-between text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-gray-900">
                            {transaction.name ?? "Unnamed transaction"}
                          </p>
                          <p className="text-[10px] text-gray-500">
                            {formatDateUTC(getTransactionDate(transaction))}
                          </p>
                        </div>
                        <span
                          className={`font-medium tabular-nums ${transaction.transactionType === TransactionType.RETURN ? "text-green-600" : "text-gray-900"}`}
                        >
                          {transaction.transactionType ===
                          TransactionType.RETURN
                            ? "+"
                            : ""}
                          {formatCurrency(Math.abs(transaction.amount))}
                        </span>
                      </div>
                    ))}
                  <div className="text-center">
                    <button
                      onClick={handleViewAllTransactions}
                      className="cursor-pointer text-center text-xs font-medium text-secondary-700 transition-colors duration-200 hover:text-secondary-800 hover:underline"
                      title={`View all ${budgetCategory.transactions.length} transactions for ${budgetCategory.name}`}
                    >
                      View all transactions
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
      </div>

      <DeleteConfirmationModal
        isOpen={!!categoryToDelete}
        onClose={handleCancelDelete}
        onConfirm={handleConfirmDelete}
        title="Delete budget category"
        message={`Are you sure you want to remove "${categoryToDelete?.name ?? ""}" from this budget? This action cannot be undone.`}
        itemName={categoryToDelete?.name ?? ""}
        isLoading={deleteBudgetCategoryMutation.isPending}
        confirmText="Delete category"
      />
    </>
  );
}
