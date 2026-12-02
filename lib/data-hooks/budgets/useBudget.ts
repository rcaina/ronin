import { useCallback } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { getBudget } from "../services/budgets";
import type { BudgetWithRelations } from "@/lib/types/budget";
import { useScheduledCutoff } from "@/lib/utils/hooks";
import { withoutScheduled } from "@/lib/utils/scheduled";

/** `month` ("YYYY-MM") scopes a continuous budget to that month; event budgets ignore it. */
export const useBudget = (
  id: string,
  excludeCardPayments?: boolean,
  month?: string,
) => {
  const { data: session } = useSession();
  const scheduledCutoff = useScheduledCutoff();
  const select = useCallback(
    (budget: BudgetWithRelations) =>
      scheduledCutoff ? withoutScheduled(budget, scheduledCutoff) : budget,
    [scheduledCutoff],
  );

  const query = useQuery<BudgetWithRelations>({
    queryKey: ["budget", id, excludeCardPayments, month],
    queryFn: () => getBudget(id, excludeCardPayments, month),
    placeholderData: keepPreviousData,
    enabled: !!session && !!id,
    staleTime: 2 * 60 * 1000,
    select,
  });

  return query;
};
