"use client";

import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Check, Info } from "lucide-react";
import { toast } from "react-hot-toast";
import Modal from "../Modal";
import Button from "../Button";
import DateInput from "../DateInput";
import { useActiveBudgets } from "@/lib/data-hooks/budgets/useBudgets";
import { findContinuousBudgetId } from "@/lib/utils/budget-month";
import { useBudgetCategories } from "@/lib/data-hooks/budgets/useBudgetCategories";
import { useCards } from "@/lib/data-hooks/cards/useCards";
import {
  useCreateRecurringTransaction,
  useUpdateRecurringTransaction,
} from "@/lib/data-hooks/recurring/useRecurring";
import type { RecurringTransactionWithRelations } from "@/lib/types/recurring";
import { PeriodType, TransactionType } from "@prisma/client";
import { UpgradeRequiredError } from "@/lib/data-hooks/services/http";
import UpgradeModal from "../UpgradeModal";
import { formatCurrency, roundToCents } from "@/lib/utils";
import { isDebitCard } from "@/lib/utils/cards";
import { getTemplateBudgetId, startDateRefusal } from "@/lib/utils/recurring";
import { INCOME_NEEDS_DEBIT_CARD } from "@/lib/utils/transaction-update";
import {
  getIncomeFundsLabel,
  getSplitBadgeLabel,
} from "@/lib/utils/transactions";

const FREQUENCY_LABELS: Record<PeriodType, string> = {
  DAILY: "Daily",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  QUARTERLY: "Quarterly",
  YEARLY: "Yearly",
  ONE_TIME: "One time",
};

const recurringSchema = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  amount: z.string().refine((val) => {
    const num = parseFloat(val);
    return !isNaN(num) && num > 0;
  }, "Amount is required and must be greater than 0"),
  transactionType: z.nativeEnum(TransactionType),
  frequency: z.nativeEnum(PeriodType),
  nextRunAt: z.string().min(1, "Start date is required"),
  endAt: z.string().optional(),
  categoryId: z.string().optional(),
  cardId: z.string().optional(),
});

type RecurringFormData = z.infer<typeof recurringSchema>;

interface RecurringTransactionFormProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  template?: RecurringTransactionWithRelations;
}

/**
 * The category the select can show: the template's own, or the one its income
 * funds in full. A deleted one is left out, since saving it would be refused.
 */
const getSingleCategory = (template?: RecurringTransactionWithRelations) => {
  const [split, ...others] = template?.splits ?? [];
  const category = split
    ? others.length === 0 &&
      !split.note &&
      roundToCents(split.amount) === roundToCents(Math.abs(template!.amount))
      ? split.category
      : null
    : template?.category;
  return category && !category.deleted ? category : null;
};

const toDateInputValue = (value: Date | string): string => {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().split("T")[0]!;
};

// The user's calendar date today; toISOString would give tomorrow on US evenings.
const todayInputValue = (): string => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
};

export default function RecurringTransactionForm({
  isOpen,
  onClose,
  onSuccess,
  template,
}: RecurringTransactionFormProps) {
  const isEditing = !!template;
  const { mutate: createRecurring, isPending: isCreating } =
    useCreateRecurringTransaction();
  const { mutate: updateRecurring, isPending: isUpdating } =
    useUpdateRecurringTransaction();
  const isPending = isCreating || isUpdating;

  const { data: activeBudgets = [] } = useActiveBudgets();
  const { data: cards = [] } = useCards();
  // useCards leaves out general cards, which a template may already use.
  const currentCard = template?.card;
  const cardOptions = [
    ...cards.map(({ id, name, cardType, user }) => ({
      id,
      cardType,
      label: `${name} (${cardType}) - ${user.name}`,
    })),
    ...(currentCard &&
    !currentCard.deleted &&
    !cards.some((card) => card.id === currentCard.id)
      ? [
          {
            id: currentCard.id,
            cardType: currentCard.cardType,
            label: `${currentCard.name} (${currentCard.cardType})`,
          },
        ]
      : []),
  ];
  const [referenceBudgetId, setReferenceBudgetId] = useState("");
  const referencePicked = useRef(false);
  const { data: budgetCategories = [] } =
    useBudgetCategories(referenceBudgetId);
  const [upgradeReason, setUpgradeReason] = useState<string | null>(null);
  // Splits the select can't show stay as they are until the user replaces them.
  const [replacesSplits, setReplacesSplits] = useState(false);
  const singleCategory = getSingleCategory(template);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
    setError,
    setValue,
    watch,
  } = useForm<RecurringFormData>({
    resolver: zodResolver(recurringSchema),
    defaultValues: {
      name: "",
      description: "",
      amount: "",
      transactionType: TransactionType.REGULAR,
      frequency: PeriodType.MONTHLY,
      nextRunAt: todayInputValue(),
      endAt: "",
      categoryId: "",
      cardId: "",
    },
  });

  const watchedType = watch("transactionType");
  const isIncome = watchedType === TransactionType.INCOME;
  const splitTotal = roundToCents(
    (template?.splits ?? []).reduce((sum, split) => sum + split.amount, 0),
  );
  const keepsSplits =
    !!template &&
    template.splits.some((split) => !split.category.deleted) &&
    !singleCategory &&
    !replacesSplits &&
    watchedType === template.transactionType;

  useEffect(() => {
    if (!isOpen) return;
    setReplacesSplits(false);
    referencePicked.current = false;
    setReferenceBudgetId("");

    if (template) {
      setValue("name", template.name ?? "");
      setValue("description", template.description ?? "");
      setValue("amount", Math.abs(template.amount).toString());
      setValue("transactionType", template.transactionType);
      setValue("frequency", template.frequency);
      setValue("nextRunAt", toDateInputValue(template.nextRunAt));
      setValue("endAt", template.endAt ? toDateInputValue(template.endAt) : "");
      setValue("categoryId", getSingleCategory(template)?.id ?? "");
      setValue("cardId", template.cardId ?? "");
    } else {
      reset({
        name: "",
        description: "",
        amount: "",
        transactionType: TransactionType.REGULAR,
        frequency: PeriodType.MONTHLY,
        nextRunAt: todayInputValue(),
        endAt: "",
        categoryId: "",
        cardId: "",
      });
    }
  }, [isOpen, template, setValue, reset]);

  // Once budgets load: the edited template's budget, else the monthly budget.
  useEffect(() => {
    if (!isOpen || referencePicked.current || activeBudgets.length === 0) {
      return;
    }
    referencePicked.current = true;
    const templateBudgetId = template && getTemplateBudgetId(template);
    setReferenceBudgetId(
      activeBudgets.find((budget) => budget.id === templateBudgetId)?.id ??
        findContinuousBudgetId(activeBudgets) ??
        activeBudgets[0]!.id,
    );
  }, [isOpen, template, activeBudgets]);

  // A reference budget is only used to filter the category dropdown — the
  // template itself doesn't store a budgetId (see lib/api-schemas/recurring.ts).
  const currentCategoryStillListed = budgetCategories.some(
    (bc) => bc.id === singleCategory?.id,
  );

  // The select swaps the "(current category)" fallback for the loaded option; re-select it.
  useEffect(() => {
    if (currentCategoryStillListed && singleCategory) {
      setValue("categoryId", singleCategory.id);
    }
  }, [currentCategoryStillListed, singleCategory, setValue]);

  const onSubmit = (data: RecurringFormData) => {
    const keepsDate =
      template && data.nextRunAt === toDateInputValue(template.nextRunAt);
    const startRefusal = keepsDate
      ? null
      : startDateRefusal(new Date(data.nextRunAt), new Date());
    if (startRefusal) {
      setError("nextRunAt", { message: startRefusal });
      return;
    }
    if (keepsSplits && parseFloat(data.amount) < splitTotal) {
      setError("amount", {
        message: `${formatCurrency(splitTotal)} of this funds categories, so it can't be less`,
      });
      return;
    }
    const card = cardOptions.find((option) => option.id === data.cardId);
    if (
      isIncome &&
      (keepsSplits || data.categoryId) &&
      (!card || !isDebitCard(card))
    ) {
      setError("cardId", { message: INCOME_NEEDS_DEBIT_CARD });
      return;
    }

    const payload = {
      name: data.name?.trim() ? data.name.trim() : undefined,
      description: data.description?.trim()
        ? data.description.trim()
        : undefined,
      amount: Math.abs(parseFloat(data.amount)),
      transactionType: data.transactionType,
      frequency: data.frequency,
      nextRunAt: new Date(data.nextRunAt).toISOString(),
      endAt: data.endAt ? new Date(data.endAt).toISOString() : undefined,
      categoryId: keepsSplits ? undefined : (data.categoryId ?? undefined),
      cardId: data.cardId ?? undefined,
    };

    const onError = (error: unknown) => {
      if (error instanceof UpgradeRequiredError) {
        setUpgradeReason(error.message);
        return;
      }
      console.error("Failed to save recurring transaction:", error);
      toast.error("Failed to save recurring transaction. Please try again.");
    };

    if (isEditing && template) {
      updateRecurring(
        // null clears an end date; undefined would leave it unchanged.
        { id: template.id, data: { ...payload, endAt: payload.endAt ?? null } },
        {
          onSuccess: () => {
            toast.success("Recurring transaction updated!");
            onSuccess?.();
            onClose();
          },
          onError,
        },
      );
    } else {
      createRecurring(payload, {
        onSuccess: () => {
          toast.success("Recurring transaction created!");
          onSuccess?.();
          onClose();
        },
        onError,
      });
    }
  };

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title={
          isEditing ? "Edit recurring transaction" : "New recurring transaction"
        }
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Name (optional)
              </label>
              <input
                type="text"
                {...register("name")}
                placeholder="e.g., Rent, Netflix"
                className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                disabled={isPending}
              />
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Amount <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-base text-gray-500 sm:text-sm">
                  $
                </span>
                <input
                  type="number"
                  step="0.01"
                  {...register("amount")}
                  placeholder="0.00"
                  className={`min-h-11 w-full rounded-xl border py-2 pl-8 pr-3 text-base focus:outline-none focus:ring-1 sm:text-sm ${
                    errors.amount
                      ? "border-red-300 focus:border-red-500 focus:ring-red-500"
                      : "border-gray-300 focus:border-secondary focus:ring-secondary"
                  }`}
                  disabled={isPending}
                />
              </div>
              {errors.amount && (
                <p className="mt-1 text-sm text-red-600">
                  {errors.amount.message}
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Transaction type <span className="text-red-500">*</span>
              </label>
              <select
                {...register("transactionType")}
                className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                disabled={isPending}
              >
                <option value={TransactionType.REGULAR}>Regular</option>
                <option value={TransactionType.INCOME}>Income</option>
                <option value={TransactionType.RETURN}>Return</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Frequency <span className="text-red-500">*</span>
              </label>
              <select
                {...register("frequency")}
                className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                disabled={isPending}
              >
                {Object.values(PeriodType).map((period) => (
                  <option key={period} value={period}>
                    {FREQUENCY_LABELS[period]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Starts on <span className="text-red-500">*</span>
              </label>
              <DateInput {...register("nextRunAt")} disabled={isPending} />
              {errors.nextRunAt && (
                <p className="mt-1 text-sm text-red-600">
                  {errors.nextRunAt.message}
                </p>
              )}
            </div>

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Ends on (optional)
              </label>
              <DateInput {...register("endAt")} disabled={isPending} />
            </div>

            {keepsSplits ? (
              <div className="sm:col-span-2">
                <p className="text-sm font-medium text-gray-700">
                  {isIncome ? "Funded categories" : "Categories"}
                </p>
                <div className="flex min-h-11 items-center justify-between gap-3 text-sm text-gray-600">
                  <span>
                    {isIncome
                      ? getIncomeFundsLabel(template.splits)
                      : getSplitBadgeLabel(template.splits.length)}{" "}
                    <span className="tabular-nums">
                      ({formatCurrency(splitTotal)})
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setReplacesSplits(true)}
                    disabled={isPending}
                  >
                    Use one category
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label className="mb-1 flex items-center gap-2 text-sm font-medium text-gray-700">
                    <span>Reference budget</span>
                    <button
                      type="button"
                      aria-label="Used only to choose a category below. Each occurrence posts into your monthly budget, or the active budget covering its date if you have none."
                      className="tap-target group relative -my-3"
                    >
                      <Info className="h-4 w-4 text-secondary-600" />
                      <span className="absolute bottom-full left-0 mb-2 hidden w-64 rounded-lg bg-primary-950 p-2 text-left text-xs font-normal text-white group-hover:block group-focus:block">
                        Used only to choose a category below. Each occurrence
                        posts into your monthly budget, or the active budget
                        covering its date if you have none.
                      </span>
                    </button>
                  </label>
                  <select
                    value={referenceBudgetId}
                    onChange={(e) => {
                      setReferenceBudgetId(e.target.value);
                      setValue("categoryId", "");
                    }}
                    className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                    disabled={isPending}
                  >
                    <option value="">No reference budget</option>
                    {activeBudgets.map((budget) => (
                      <option key={budget.id} value={budget.id}>
                        {budget.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700">
                    {isIncome
                      ? "Fund a category (optional)"
                      : "Category (optional)"}
                  </label>
                  <select
                    {...register("categoryId")}
                    className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                    disabled={isPending || !referenceBudgetId}
                  >
                    <option value="">
                      {referenceBudgetId
                        ? "No category"
                        : "Select a reference budget first"}
                    </option>
                    {budgetCategories.map((bc) => (
                      <option key={bc.id} value={bc.id}>
                        {bc.name}
                      </option>
                    ))}
                    {singleCategory && !currentCategoryStillListed && (
                      <option value={singleCategory.id}>
                        {singleCategory.name} (current category)
                      </option>
                    )}
                  </select>
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Payment method (optional)
              </label>
              <select
                {...register("cardId")}
                className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                disabled={isPending}
              >
                <option value="">Select a payment method</option>
                {cardOptions.map((card) => (
                  <option key={card.id} value={card.id}>
                    {card.label}
                  </option>
                ))}
              </select>
              {errors.cardId && (
                <p className="mt-1 text-sm text-red-600">
                  {errors.cardId.message}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Description (optional)
              </label>
              <textarea
                {...register("description")}
                rows={2}
                placeholder="Additional details"
                className="min-h-11 w-full rounded-xl border border-gray-300 px-3 py-2 text-base focus:border-secondary focus:outline-none focus:ring-1 focus:ring-secondary sm:text-sm"
                disabled={isPending}
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 border-t border-gray-200 pt-4">
            <Button
              type="button"
              onClick={onClose}
              disabled={isPending}
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isPending}
              variant="primary"
              isLoading={isPending}
            >
              <Check className="mr-2 h-4 w-4" />
              {isEditing ? "Save changes" : "Create recurring transaction"}
            </Button>
          </div>
        </form>
      </Modal>

      <UpgradeModal
        isOpen={upgradeReason !== null}
        onClose={() => setUpgradeReason(null)}
        reason={upgradeReason ?? undefined}
      />
    </>
  );
}
