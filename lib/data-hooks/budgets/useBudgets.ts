import { useCallback } from "react";
import {
  keepPreviousData,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import {
  getBudgets,
  updateBudget,
  deleteBudget,
  markBudgetCompleted,
  markBudgetArchived,
  reactivateBudget,
  createBudgetFromScratchWithCards,
  getOrCreateContinuousBudget,
} from "../services/budgets";
import type { BudgetWithRelations, UpdateBudgetData } from "@/lib/types/budget";
import { useScheduledCutoff } from "@/lib/utils/hooks";
import { withoutScheduled } from "@/lib/utils/scheduled";
import type { BudgetStatus } from "@prisma/client";

export const useBudgets = (
  status?: BudgetStatus,
  excludeCardPayments?: boolean,
) => {
  const { data: session } = useSession();
  const scheduledCutoff = useScheduledCutoff();
  const select = useCallback(
    (data: BudgetWithRelations[]) => {
      // Ensure data is always an array, even if placeholderData or cached data is not
      const budgets = Array.isArray(data) ? data : [];
      return scheduledCutoff
        ? budgets.map((budget) => withoutScheduled(budget, scheduledCutoff))
        : budgets;
    },
    [scheduledCutoff],
  );

  const query = useQuery({
    queryKey: ["budgets", status, excludeCardPayments],
    queryFn: () => getBudgets(status, excludeCardPayments),
    placeholderData: keepPreviousData,
    enabled: !!session,
    staleTime: 2 * 60 * 1000,
    select,
  });

  return query;
};

export const useActiveBudgets = (excludeCardPayments?: boolean) => {
  return useBudgets("ACTIVE", excludeCardPayments);
};

export const useCompletedBudgets = (excludeCardPayments?: boolean) => {
  return useBudgets("COMPLETED", excludeCardPayments);
};

export const useArchivedBudgets = (excludeCardPayments?: boolean) => {
  return useBudgets("ARCHIVED", excludeCardPayments);
};

export const useMarkBudgetCompleted = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: markBudgetCompleted,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};

export const useMarkBudgetArchived = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: markBudgetArchived,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};

export const useReactivateBudget = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: reactivateBudget,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};

export const useGetOrCreateContinuousBudget = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: getOrCreateContinuousBudget,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};

type CreateBudgetWithCardsVariables = Parameters<
  typeof createBudgetFromScratchWithCards
>[0];
type CreateBudgetWithCardsResponse = Awaited<
  ReturnType<typeof createBudgetFromScratchWithCards>
>;

export const useCreateBudgetFromScratchWithCards = () => {
  const queryClient = useQueryClient();

  return useMutation<
    CreateBudgetWithCardsResponse,
    Error,
    CreateBudgetWithCardsVariables
  >({
    mutationFn: createBudgetFromScratchWithCards,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};

export const useUpdateBudget = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: UpdateBudgetData }) =>
      updateBudget(id, data),
    onSuccess: (_, variables) => {
      // Invalidate both the specific budget and the budgets list
      void queryClient.invalidateQueries({
        queryKey: ["budget", variables.id],
      });
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};

export const useDeleteBudget = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => deleteBudget(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["budgets"] });
    },
  });
};
