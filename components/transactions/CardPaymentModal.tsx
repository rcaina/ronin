"use client";

import { useState, useEffect, useId, useMemo } from "react";
import { toast } from "react-hot-toast";
import { useCards } from "@/lib/data-hooks/cards/useCards";
import { useActiveBudgets } from "@/lib/data-hooks/budgets/useBudgets";
import { findContinuousBudgetId } from "@/lib/utils/budget-month";
import {
  useCardPayment,
  useCreateCardPayment,
  useUpdateCardPayment,
} from "@/lib/data-hooks/transactions/useTransactions";
import type { TransactionWithRelations } from "@/lib/types/transaction";
import { CARD_TYPE_LABELS, isDebitCard } from "@/lib/utils/cards";
import { isTransfer as isTransferRow } from "@/lib/utils/transactions";

import Button from "@/components/Button";
import Modal from "@/components/Modal";
import { CardType } from "@prisma/client";

interface CardPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingTransaction?: TransactionWithRelations | null;
  onSuccess?: () => void;
  currentCardId?: string; // Optional current card ID to pre-select
  budgetId?: string;
}

const emptyForm = {
  name: "",
  description: "",
  amount: "",
  budgetId: "",
  fromCardId: "",
  toCardId: "",
};

export function CardPaymentModal({
  isOpen,
  onClose,
  editingTransaction,
  onSuccess,
  currentCardId,
  budgetId,
}: CardPaymentModalProps) {
  const { data: allCards = [] } = useCards();
  const { data: budgets = [] } = useActiveBudgets();
  const createCardPaymentMutation = useCreateCardPayment();
  const updateCardPaymentMutation = useUpdateCardPayment();
  const { data: editingPayment, error: editingPaymentError } = useCardPayment(
    isOpen ? editingTransaction?.id : undefined,
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const fieldId = useId();
  const [formData, setFormData] = useState(emptyForm);

  // Both cards must be on the payment's budget, or the API refuses them.
  const cards = useMemo(
    () => allCards.filter((card) => card.budgetId === formData.budgetId),
    [allCards, formData.budgetId],
  );

  // Memoize the current card lookup to avoid dependency array issues
  const currentCard = useMemo(() => {
    return allCards.find((card) => card.id === currentCardId);
  }, [allCards, currentCardId]);

  // Memoize the card type to avoid dependency array issues
  const currentCardType = useMemo(() => {
    return currentCard?.cardType;
  }, [currentCard?.cardType]);

  const currentCardBudgetId = currentCard?.budgetId ?? undefined;

  const toCardType = allCards.find(
    (card) => card.id === formData.toCardId,
  )?.cardType;
  // Until an edited payment loads, its row says whether it is a transfer.
  const isTransfer = toCardType
    ? toCardType !== CardType.CREDIT && toCardType !== CardType.BUSINESS_CREDIT
    : !!editingTransaction && isTransferRow(editingTransaction);
  const noun = isTransfer ? "Transfer" : "Card payment";

  useEffect(() => {
    if (editingTransaction) {
      if (!editingPayment) {
        setFormData(emptyForm);
        return;
      }
      setFormData({
        name: editingPayment.name ?? "",
        description: editingPayment.description ?? "",
        amount: Math.abs(editingPayment.amount).toString(),
        budgetId: editingPayment.budgetId,
        fromCardId: editingPayment.fromCardId ?? "",
        toCardId: editingPayment.toCardId ?? "",
      });
    } else {
      const isCredit =
        currentCardType === CardType.CREDIT ||
        currentCardType === CardType.BUSINESS_CREDIT;

      setFormData({
        name: "",
        description: "",
        amount: "",
        budgetId: budgetId ?? currentCardBudgetId ?? "",
        fromCardId: isCredit ? "" : (currentCardId ?? ""),
        toCardId: isCredit ? (currentCardId ?? "") : "",
      });
    }
  }, [
    editingTransaction,
    editingPayment,
    currentCardId,
    currentCardType,
    currentCardBudgetId,
    budgetId,
  ]);

  // Set default budget when budgets are loaded and no budgetId is provided
  useEffect(() => {
    if (
      !editingTransaction &&
      !budgetId &&
      budgets.length > 0 &&
      !formData.budgetId
    ) {
      setFormData((prev) => ({
        ...prev,
        budgetId: findContinuousBudgetId(budgets) ?? budgets[0]?.id ?? "",
      }));
    }
  }, [budgets, editingTransaction, budgetId, formData.budgetId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);

    try {
      const amount = Math.abs(parseFloat(formData.amount));
      if (editingTransaction) {
        const { budgetId: paymentBudgetId, ...data } = formData;
        await updateCardPaymentMutation.mutateAsync({
          id: editingTransaction.id,
          budgetId: paymentBudgetId,
          data: { ...data, amount },
        });
        toast.success(`${noun} updated`);
      } else {
        await createCardPaymentMutation.mutateAsync({ ...formData, amount });
        toast.success(`${noun} created`);
      }

      setFormData(emptyForm);
      onClose();
      onSuccess?.();
    } catch (error) {
      console.error("Error saving card payment:", error);
      toast.error(
        editingTransaction && error instanceof Error
          ? error.message
          : `Failed to ${editingTransaction ? "save" : "create"} ${noun.toLowerCase()}. Please try again.`,
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleInputChange = (field: string, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
  };

  // Filter cards by type for better UX. Note: "debit" here intentionally
  // includes CASH as a payment source, in addition to DEBIT/BUSINESS_DEBIT.
  const debitCards = cards.filter(
    (card) => isDebitCard(card) || card.cardType === CardType.CASH,
  );
  const creditCards = cards.filter(
    (card) =>
      card.cardType === CardType.CREDIT ||
      card.cardType === CardType.BUSINESS_CREDIT,
  );
  const transferCards = debitCards.filter(
    (card) => card.id !== formData.fromCardId,
  );

  const isPending =
    isSubmitting ||
    createCardPaymentMutation.isPending ||
    updateCardPaymentMutation.isPending;
  const labelClass = "mb-1 block text-xs font-medium text-gray-500";
  const fieldClass =
    "min-h-11 w-full rounded-xl border border-gray-300 bg-surface-card px-3 py-2 text-sm text-gray-900 focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary";
  const cardLabel = (card: (typeof cards)[number]) =>
    `${card.name} · ${CARD_TYPE_LABELS[card.cardType]} · ${card.user.name}`;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      variant="sheet"
      title={
        editingTransaction
          ? `Edit ${noun.toLowerCase()}`
          : isTransfer
            ? "Transfer money"
            : "Pay card or transfer"
      }
      footer={
        <div className="flex gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isPending}
            className="flex-1"
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form={`${fieldId}-form`}
            isLoading={isPending}
            disabled={
              isPending ||
              (!!editingTransaction && !editingPayment) ||
              !formData.amount ||
              !formData.budgetId ||
              !formData.fromCardId ||
              !formData.toCardId
            }
            className="flex-1"
          >
            {editingTransaction
              ? `Save ${isTransfer ? "transfer" : "payment"}`
              : isTransfer
                ? "Transfer"
                : "Pay card"}
          </Button>
        </div>
      }
    >
      {editingTransaction && editingPaymentError && (
        <p className="mb-4 text-sm text-red-600">
          {editingPaymentError.message}
        </p>
      )}
      {editingTransaction && !editingPayment && !editingPaymentError && (
        <p className="mb-4 text-sm text-gray-500">Loading…</p>
      )}

      <form
        id={`${fieldId}-form`}
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4"
      >
        <div>
          <label htmlFor={`${fieldId}-amount`} className={labelClass}>
            Amount
          </label>
          <input
            id={`${fieldId}-amount`}
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            required
            value={formData.amount}
            onChange={(e) => handleInputChange("amount", e.target.value)}
            placeholder="0.00"
            className={`${fieldClass} tabular-nums`}
          />
        </div>

        {!budgetId && !editingTransaction?.budgetId && (
          <div>
            <label htmlFor={`${fieldId}-budget`} className={labelClass}>
              Budget
            </label>
            <select
              id={`${fieldId}-budget`}
              value={formData.budgetId}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  budgetId: e.target.value,
                  fromCardId: "",
                  toCardId: "",
                }))
              }
              required
              className={fieldClass}
            >
              <option value="">Select a budget</option>
              {budgets.map((budget) => (
                <option key={budget.id} value={budget.id}>
                  {budget.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label htmlFor={`${fieldId}-from`} className={labelClass}>
            From (debit or cash)
          </label>
          <select
            id={`${fieldId}-from`}
            value={formData.fromCardId}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                fromCardId: e.target.value,
                toCardId: prev.toCardId === e.target.value ? "" : prev.toCardId,
              }))
            }
            required
            className={fieldClass}
          >
            <option value="">Select a card</option>
            {debitCards.map((card) => (
              <option key={card.id} value={card.id}>
                {cardLabel(card)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={`${fieldId}-to`} className={labelClass}>
            To
          </label>
          <select
            id={`${fieldId}-to`}
            value={formData.toCardId}
            onChange={(e) => handleInputChange("toCardId", e.target.value)}
            required
            className={fieldClass}
          >
            <option value="">Select a card</option>
            {creditCards.length > 0 && (
              <optgroup label="Credit cards">
                {creditCards.map((card) => (
                  <option key={card.id} value={card.id}>
                    {cardLabel(card)}
                  </option>
                ))}
              </optgroup>
            )}
            {transferCards.length > 0 && (
              <optgroup label="Debit and cash">
                {transferCards.map((card) => (
                  <option key={card.id} value={card.id}>
                    {cardLabel(card)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div>
          <label htmlFor={`${fieldId}-name`} className={labelClass}>
            Name (optional)
          </label>
          <input
            id={`${fieldId}-name`}
            type="text"
            value={formData.name}
            onChange={(e) => handleInputChange("name", e.target.value)}
            placeholder={
              isTransfer ? "e.g. Move to savings" : "e.g. Credit card payment"
            }
            className={fieldClass}
          />
        </div>

        <div>
          <label htmlFor={`${fieldId}-description`} className={labelClass}>
            Description (optional)
          </label>
          <textarea
            id={`${fieldId}-description`}
            value={formData.description}
            onChange={(e) => handleInputChange("description", e.target.value)}
            placeholder="e.g. Monthly payment for Chase card"
            rows={2}
            className={fieldClass}
          />
        </div>
      </form>
    </Modal>
  );
}
