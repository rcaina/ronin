import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { STATUS_COLORS } from "@/components/recharts/theme";
import { cn, formatCurrency } from "@/lib/utils";
import type { MonthKey } from "@/lib/utils/budget-month";
import { UNCATEGORIZED_ID, UNCATEGORIZED_LABEL } from "@/lib/utils/spending";

interface UncategorizedLineProps {
  budgetId: string;
  month?: MonthKey;
  amount: number;
  className?: string;
}

/** A budget's spending with no category, linking to those transactions. */
export default function UncategorizedLine({
  budgetId,
  month,
  amount,
  className,
}: UncategorizedLineProps) {
  const params = new URLSearchParams({ category: UNCATEGORIZED_ID });
  if (month) params.set("month", month);

  return (
    <Link
      href={`/budgets/${budgetId}/transactions?${params.toString()}`}
      className={cn(
        "flex min-h-11 items-center justify-between gap-3 text-xs font-medium text-gray-900 transition-colors duration-150 ease-brand hover:text-secondary-800",
        className,
      )}
    >
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-2 w-2 rounded-full"
          style={{ backgroundColor: STATUS_COLORS.neutral }}
        />
        {UNCATEGORIZED_LABEL}
      </span>
      <span className="flex items-center gap-1 tabular-nums">
        {formatCurrency(amount)}
        <ChevronRight className="h-4 w-4 text-gray-400" aria-hidden="true" />
      </span>
    </Link>
  );
}
