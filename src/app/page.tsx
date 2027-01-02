"use client";

import {
  daysLeftInWindow,
  getMonthWindow,
  toMonthKey,
} from "@/lib/utils/budget-month";
import { useState } from "react";
import { useSession } from "next-auth/react";
import { useBudgets } from "@/lib/data-hooks/budgets/useBudgets";
import { useAllTransactions } from "@/lib/data-hooks/transactions/useTransactions";
import {
  Target,
  Plus,
  ArrowRight,
  ChevronRight,
  Receipt,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import ScheduledBadge from "@/components/transactions/ScheduledBadge";
import ScheduledToggle from "@/components/ScheduledToggle";
import ActionRow from "@/components/ActionRow";
import { Metric, MetricStrip } from "@/components/MetricStrip";
import Tabs from "@/components/Tabs";
import MissingDateWarning from "@/components/transactions/MissingDateWarning";
import { usePageLoading } from "@/components/ConditionalLayout";
import { ChartContainer } from "@/components/recharts/ChartWrapper";
import {
  CHART_COLORS,
  STATUS_COLORS,
  ChartEmptyState,
  chartAxisProps,
  chartCursorFill,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  chartTooltipStyle,
  formatChartCurrency,
  formatCompactCurrency,
} from "@/components/recharts/theme";
import {
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  LabelList,
} from "recharts";
import { TransactionType, BudgetStatus, PeriodType } from "@prisma/client";
import {
  cn,
  formatCurrency,
  formatDateUTC,
  roundToCents,
  formatMetricCurrency,
} from "@/lib/utils";
import {
  SPLIT_BADGE_CLASSES,
  getCardTransactionDisplay,
  getIncomeFundsLabel,
} from "@/lib/utils/transactions";
import {
  calculateBudgetSpent,
  calculateBudgetSpentInWindow,
  calculateCategorySpentInWindow,
  calculateSpendingPercentage,
  calculateTotalIncome,
  calculateTotalIncomeInWindow,
  calculateUncategorizedSpentInWindow,
  getTransactionDate,
  isUncategorizedSpending,
  type DateWindow,
  UNCATEGORIZED_LABEL,
} from "@/lib/utils/spending";

type Timeframe = "1m" | "3m" | "6m" | "1y" | "all";

const TIMEFRAMES: {
  value: Timeframe;
  shortLabel: string;
  label: string;
  months: number | null;
}[] = [
  { value: "1m", shortLabel: "1M", label: "past month", months: 1 },
  { value: "3m", shortLabel: "3M", label: "past 3 months", months: 3 },
  { value: "6m", shortLabel: "6M", label: "past 6 months", months: 6 },
  { value: "1y", shortLabel: "1Y", label: "past year", months: 12 },
  { value: "all", shortLabel: "All", label: "all time", months: null },
];

export default function HomePage() {
  const { data: session, status } = useSession();
  const { data: budgets = [], isLoading: budgetsLoading } = useBudgets(
    undefined,
    true,
  ); // Exclude card payments for calculations

  const { data: transactions = [], isLoading: transactionsLoading } =
    useAllTransactions();

  const [timeframe, setTimeframe] = useState<Timeframe>("1y");

  const isPageLoading =
    status === "loading" || budgetsLoading || transactionsLoading;
  usePageLoading(isPageLoading, "Loading your financial overview...");
  if (isPageLoading) {
    return null;
  }

  // Resolve the selected timeframe into a date window. `null` = all time.
  const selectedTimeframe =
    TIMEFRAMES.find((tf) => tf.value === timeframe) ?? TIMEFRAMES[3]!;
  const dateWindow: DateWindow | null =
    selectedTimeframe.months == null
      ? null
      : (() => {
          const end = new Date();
          const start = new Date();
          start.setMonth(start.getMonth() - selectedTimeframe.months);
          return { start, end };
        })();
  const timeframeCaption =
    selectedTimeframe.label.charAt(0).toUpperCase() +
    selectedTimeframe.label.slice(1);

  // Filter out deleted and archived budgets
  const activeBudgets = budgets.filter(
    (budget) => !budget.deleted && budget.status !== BudgetStatus.ARCHIVED,
  );
  const inProgressBudgets = activeBudgets.filter(
    (budget) => budget.status === BudgetStatus.ACTIVE,
  );

  // Calculate financial metrics within the selected time window
  const totalIncome = roundToCents(
    activeBudgets.reduce(
      (sum, budget) => sum + calculateTotalIncomeInWindow(budget, dateWindow),
      0,
    ),
  );

  const totalSpent = roundToCents(
    activeBudgets.reduce(
      (sum, budget) => sum + calculateBudgetSpentInWindow(budget, dateWindow),
      0,
    ),
  );

  const totalRemaining = roundToCents(totalIncome - totalSpent);
  const metricStrip = [totalIncome, totalSpent, totalRemaining];
  const spendingPercentage = roundToCents(
    calculateSpendingPercentage(totalSpent, totalIncome),
  );

  // Prepare data for pie chart (Spent vs Remaining)
  const incomeBreakdownData = [
    {
      name: "Spent",
      value: totalSpent,
      color: CHART_COLORS[0], // brand gold
    },
    {
      name: "Remaining",
      value: Math.max(0, totalRemaining),
      color: CHART_COLORS[2], // sage
    },
  ];

  // Prepare data for spending by category
  const categorySpendingMap = new Map<string, number>();
  activeBudgets.forEach((budget) => {
    (budget.categories ?? []).forEach((category) => {
      const categorySpent = calculateCategorySpentInWindow(
        category,
        dateWindow,
      );
      if (categorySpent > 0) {
        const current = categorySpendingMap.get(category.name) ?? 0;
        categorySpendingMap.set(category.name, current + categorySpent);
      }
    });
  });
  const uncategorized = roundToCents(
    activeBudgets.reduce(
      (sum, budget) =>
        sum + calculateUncategorizedSpentInWindow(budget, dateWindow),
      0,
    ),
  );
  const uncategorizedEntry = {
    // A category may itself be named "Uncategorized".
    name: categorySpendingMap.has(UNCATEGORIZED_LABEL)
      ? "No category"
      : UNCATEGORIZED_LABEL,
    value: uncategorized,
  };

  const categorySpendingData = [
    ...Array.from(categorySpendingMap.entries()).map(([name, value]) => ({
      name,
      value: roundToCents(value),
    })),
    ...(uncategorized > 0 ? [uncategorizedEntry] : []),
  ]
    .sort((a, b) => b.value - a.value)
    .slice(0, 8); // Top 8 categories

  // The continuous budget's period is the current month.
  const thisMonth = getMonthWindow(toMonthKey(new Date()));

  // Prepare data for spending by budget period
  const periodSpendingData = inProgressBudgets
    .map((budget) => {
      const periodStart = budget.endAt
        ? new Date(budget.startAt)
        : thisMonth.start;
      const periodEnd = budget.endAt ? new Date(budget.endAt) : thisMonth.end;

      const budgetIncome = budget.endAt
        ? calculateTotalIncome(budget)
        : calculateTotalIncomeInWindow(budget, thisMonth);
      const periodSpent = calculateBudgetSpentInWindow(budget, {
        start: periodStart,
        end: periodEnd,
      });

      // Format period label
      const periodLabel =
        budget.period === PeriodType.WEEKLY
          ? "Weekly"
          : budget.period === PeriodType.MONTHLY
            ? "Monthly"
            : budget.period === PeriodType.QUARTERLY
              ? "Quarterly"
              : budget.period === PeriodType.YEARLY
                ? "Yearly"
                : "One-Time";

      return {
        name:
          budget.name.length > 12
            ? budget.name.substring(0, 12) + "..."
            : budget.name,
        period: periodLabel,
        spent: roundToCents(periodSpent),
        income: roundToCents(budgetIncome),
        utilization: roundToCents(
          calculateSpendingPercentage(periodSpent, budgetIncome),
        ),
      };
    })
    .filter((item) => item.income > 0 || item.spent > 0)
    .sort((a, b) => b.spent - a.spent)
    .slice(0, 8); // Top 8 budgets by spending

  // Prepare data for budget utilization & time remaining
  const budgetUtilizationData = inProgressBudgets
    .map((budget) => {
      const periodStart = budget.endAt
        ? new Date(budget.startAt)
        : thisMonth.start;
      const periodEnd = budget.endAt ? new Date(budget.endAt) : thisMonth.end;

      const budgetIncome = budget.endAt
        ? calculateTotalIncome(budget)
        : calculateTotalIncomeInWindow(budget, thisMonth);
      const budgetSpent = budget.endAt
        ? calculateBudgetSpent(budget)
        : calculateBudgetSpentInWindow(budget, thisMonth);

      const daysRemaining = daysLeftInWindow(
        { start: periodStart, end: periodEnd },
        new Date(),
      );
      const utilization = roundToCents(
        calculateSpendingPercentage(budgetSpent, budgetIncome),
      );

      // Determine status color
      let statusColor: string = STATUS_COLORS.positive;
      if (utilization > 90) {
        statusColor = STATUS_COLORS.negative;
      } else if (utilization > 75) {
        statusColor = STATUS_COLORS.warning;
      }

      return {
        name:
          budget.name.length > 10
            ? budget.name.substring(0, 10) + "..."
            : budget.name,
        utilization: utilization,
        daysRemaining: daysRemaining,
        spent: roundToCents(budgetSpent),
        income: roundToCents(budgetIncome),
        statusColor: statusColor,
      };
    })
    .filter((item) => item.income > 0 || item.spent > 0)
    .sort((a, b) => b.utilization - a.utilization) // Sort by utilization (highest first)
    .slice(0, 8); // Top 8 budgets

  // Get recent transactions (last 5, excluding card payments and
  // transactions that belong to deleted or archived budgets)
  const recentTransactions = transactions
    .filter(
      (transaction) =>
        transaction.transactionType !== TransactionType.CARD_PAYMENT &&
        !transaction.Budget?.deleted &&
        transaction.Budget?.status !== BudgetStatus.ARCHIVED,
    )
    .sort(
      (a, b) =>
        getTransactionDate(b).getTime() - getTransactionDate(a).getTime(),
    )
    .slice(0, 5);

  const currentBudget =
    inProgressBudgets.find((budget) => budget.kind === "CONTINUOUS") ??
    [...inProgressBudgets].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    )[0];

  return (
    <div className="flex flex-col bg-surface lg:h-screen">
      <PageHeader
        title={`Welcome back, ${session?.user?.name?.split(" ")[0] ?? "User"}! 👋`}
        description={
          selectedTimeframe.months == null
            ? "Here's your all-time financial overview"
            : `Here's your financial overview for the ${selectedTimeframe.label}`
        }
      />

      <div className="pt-4 lg:flex-1 lg:overflow-hidden lg:pt-0">
        <div className="lg:h-full lg:overflow-y-auto">
          <div className="mx-auto w-full px-4 py-4 pb-28 sm:px-6 lg:px-8 lg:pb-8">
            {/* Time-frame selector */}
            <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <Tabs
                size="compact"
                scroll
                className="shrink-0"
                ariaLabel="Select time frame"
                items={TIMEFRAMES.map((tf) => ({
                  id: tf.value,
                  label: tf.shortLabel,
                }))}
                value={timeframe}
                onChange={setTimeframe}
              />
              <ScheduledToggle className="ml-auto" />
            </div>

            <MetricStrip className="mb-4">
              <Metric
                label="Total income"
                value={formatMetricCurrency(totalIncome, metricStrip)}
                hint={`Across ${activeBudgets.length} budget${activeBudgets.length !== 1 ? "s" : ""}`}
                valueClassName="text-green-600"
              />
              <Metric
                label="Total spent"
                value={formatMetricCurrency(totalSpent, metricStrip)}
                hint={`${spendingPercentage.toFixed(1)}% of income`}
              />
              <Metric
                label="Remaining"
                value={formatMetricCurrency(
                  Math.abs(totalRemaining),
                  metricStrip,
                )}
                hint={
                  totalRemaining >= 0 ? "Available to spend" : "Over budget"
                }
                valueClassName={
                  totalRemaining >= 0 ? undefined : "text-red-600"
                }
              />
              <Metric
                label="Active budgets"
                value={inProgressBudgets.length}
                hint="In progress"
              />
            </MetricStrip>

            {/* Financial Overview Charts — swipeable row on mobile, grid on larger screens */}
            <div className="scrollbar-hide mb-4 flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1 sm:grid sm:grid-cols-2 sm:overflow-visible sm:pb-0 xl:grid-cols-4">
              {/* Income Breakdown Donut Chart */}
              <div className="card-surface min-w-[16rem] snap-start p-4 sm:min-w-0">
                <div className="mb-2">
                  <h3 className="text-sm font-semibold text-gray-900">
                    Income breakdown
                  </h3>
                  <p className="text-xs font-medium text-gray-400">
                    {timeframeCaption}
                  </p>
                </div>
                {totalIncome > 0 || totalSpent > 0 ? (
                  <>
                    <ChartContainer height={160}>
                      <PieChart>
                        <Pie
                          data={incomeBreakdownData}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          label={false}
                          innerRadius={38}
                          outerRadius={58}
                          paddingAngle={3}
                          cornerRadius={4}
                          dataKey="value"
                          stroke="none"
                        >
                          {incomeBreakdownData.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={chartTooltipStyle}
                          labelStyle={chartTooltipLabelStyle}
                          itemStyle={chartTooltipItemStyle}
                          formatter={(value: number | undefined) =>
                            value !== undefined
                              ? formatChartCurrency(value)
                              : ""
                          }
                        />
                      </PieChart>
                    </ChartContainer>
                    <div className="mt-2 flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs">
                      {incomeBreakdownData.map((item) => (
                        <div
                          key={item.name}
                          className="flex items-center gap-1.5"
                        >
                          <div
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          <span className="text-gray-500">{item.name}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <ChartEmptyState icon={Target} message="No data yet" />
                )}
              </div>

              {/* Spending by Category Bar Chart */}
              <div className="card-surface min-w-[16rem] snap-start p-4 sm:min-w-0">
                <div className="mb-2">
                  <h3 className="text-sm font-semibold text-gray-900">
                    Top spending categories
                  </h3>
                  <p className="text-xs font-medium text-gray-400">
                    {timeframeCaption}
                  </p>
                </div>
                {categorySpendingData.length > 0 ? (
                  <ChartContainer height={200}>
                    <BarChart data={categorySpendingData}>
                      <XAxis
                        dataKey="name"
                        angle={-35}
                        textAnchor="end"
                        height={48}
                        {...chartAxisProps}
                        fontSize={9}
                      />
                      <YAxis
                        tickFormatter={(value: unknown) =>
                          typeof value === "number"
                            ? formatCompactCurrency(value)
                            : ""
                        }
                        {...chartAxisProps}
                        fontSize={9}
                        width={42}
                      />
                      <Tooltip
                        cursor={{ fill: chartCursorFill }}
                        contentStyle={chartTooltipStyle}
                        labelStyle={chartTooltipLabelStyle}
                        itemStyle={chartTooltipItemStyle}
                        formatter={(value: unknown) =>
                          typeof value === "number"
                            ? formatChartCurrency(value)
                            : String(value)
                        }
                      />
                      <Bar
                        dataKey="value"
                        fill={CHART_COLORS[0]}
                        radius={[6, 6, 0, 0]}
                      />
                    </BarChart>
                  </ChartContainer>
                ) : (
                  <ChartEmptyState icon={Receipt} message="No spending yet" />
                )}
              </div>

              {/* Spending by Budget Period Bar Chart */}
              <div className="card-surface min-w-[16rem] snap-start p-4 sm:min-w-0">
                <div className="mb-2">
                  <h3 className="text-sm font-semibold text-gray-900">
                    Spending by budget period
                  </h3>
                  <p className="text-xs font-medium text-gray-400">
                    Across all budgets
                  </p>
                </div>
                {periodSpendingData.length > 0 ? (
                  <ChartContainer height={200}>
                    <BarChart data={periodSpendingData}>
                      <XAxis
                        dataKey="name"
                        angle={-35}
                        textAnchor="end"
                        height={48}
                        {...chartAxisProps}
                        fontSize={9}
                      />
                      <YAxis
                        tickFormatter={(value: unknown) =>
                          typeof value === "number"
                            ? formatCompactCurrency(value)
                            : ""
                        }
                        {...chartAxisProps}
                        fontSize={9}
                        width={42}
                      />
                      <Tooltip
                        cursor={{ fill: chartCursorFill }}
                        contentStyle={chartTooltipStyle}
                        labelStyle={chartTooltipLabelStyle}
                        itemStyle={chartTooltipItemStyle}
                        formatter={(value: unknown, name?: string) => {
                          if (name === "spent") {
                            return typeof value === "number"
                              ? [formatChartCurrency(value), "Spent"]
                              : [String(value), "Spent"];
                          }
                          if (name === "utilization") {
                            return typeof value === "number"
                              ? [`${value.toFixed(1)}%`, "Utilization"]
                              : [String(value), "Utilization"];
                          }
                          return [String(value), name ?? ""];
                        }}
                        labelFormatter={(label) => `Budget: ${label}`}
                      />
                      <Bar
                        dataKey="spent"
                        fill={CHART_COLORS[0]}
                        radius={[6, 6, 0, 0]}
                      />
                    </BarChart>
                  </ChartContainer>
                ) : (
                  <ChartEmptyState icon={Target} message="No spending yet" />
                )}
              </div>

              {/* Budget Utilization & Time Remaining Bar Chart */}
              <div className="card-surface min-w-[16rem] snap-start p-4 sm:min-w-0">
                <div className="mb-2">
                  <h3 className="text-sm font-semibold text-gray-900">
                    Budget utilization & time
                  </h3>
                  <p className="text-xs font-medium text-gray-400">
                    Share of income spent, days left
                  </p>
                </div>
                {budgetUtilizationData.length > 0 ? (
                  <ChartContainer height={200}>
                    <BarChart
                      data={budgetUtilizationData}
                      layout="vertical"
                      margin={{ top: 5, right: 44, left: 0, bottom: 5 }}
                    >
                      <XAxis
                        type="number"
                        domain={[0, (max: number) => Math.max(100, max)]}
                        tickFormatter={(value: unknown) =>
                          typeof value === "number" ? `${value}%` : ""
                        }
                        {...chartAxisProps}
                        fontSize={9}
                      />
                      <YAxis
                        type="category"
                        dataKey="name"
                        width={55}
                        {...chartAxisProps}
                        fontSize={9}
                      />
                      <Tooltip
                        cursor={{ fill: chartCursorFill }}
                        contentStyle={chartTooltipStyle}
                        labelStyle={chartTooltipLabelStyle}
                        itemStyle={chartTooltipItemStyle}
                        formatter={(value: unknown) => [
                          typeof value === "number"
                            ? `${value.toFixed(1)}%`
                            : String(value),
                          "Of income spent",
                        ]}
                        labelFormatter={(label) => `Budget: ${label}`}
                      />
                      <Bar dataKey="utilization" radius={[0, 6, 6, 0]}>
                        {budgetUtilizationData.map((entry, index) => (
                          <Cell
                            key={`cell-${index}`}
                            fill={entry.statusColor}
                          />
                        ))}
                        <LabelList
                          dataKey="daysRemaining"
                          position="right"
                          fontSize={9}
                          fill="var(--chart-axis)"
                          formatter={(value: unknown) =>
                            value === 1 ? "1 day" : `${String(value)} days`
                          }
                        />
                      </Bar>
                    </BarChart>
                  </ChartContainer>
                ) : (
                  <ChartEmptyState icon={Target} message="No budgets yet" />
                )}
              </div>
            </div>

            {/* Main Content Grid */}
            <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-3 lg:gap-4">
              {/* Recent Activity */}
              <div className="lg:col-span-2">
                <div className="card-surface p-4 sm:p-5">
                  <div className="mb-3 flex flex-col items-start justify-between gap-2 sm:flex-row sm:items-center">
                    <h2 className="text-sm font-semibold text-gray-900">
                      Recent activity
                    </h2>
                    <Link
                      href="/transactions"
                      className="flex items-center gap-1 text-xs font-medium text-secondary-700 transition-colors duration-200 hover:text-secondary-800"
                    >
                      <span>View all</span>
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>

                  {recentTransactions.length > 0 ? (
                    <div className="divide-y divide-gray-200/70">
                      {recentTransactions.map((transaction) => {
                        const amountDisplay = getCardTransactionDisplay(
                          transaction.transactionType,
                          null,
                          transaction.amount,
                        );
                        return (
                          <div
                            key={transaction.id}
                            className="flex items-center justify-between py-3"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-secondary/10">
                                <Receipt className="h-3.5 w-3.5 text-secondary-600" />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-xs font-medium text-gray-900 sm:text-sm">
                                  {transaction.name ?? "Unnamed transaction"}
                                </p>
                                <p className="flex items-center gap-1 text-xs text-gray-500">
                                  {transaction.splits &&
                                  transaction.splits.length > 0 ? (
                                    <span
                                      className={cn(
                                        "inline-flex min-w-0 items-center truncate rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                                        SPLIT_BADGE_CLASSES,
                                      )}
                                    >
                                      {transaction.transactionType === "INCOME"
                                        ? getIncomeFundsLabel(
                                            transaction.splits,
                                          )
                                        : "Split"}
                                    </span>
                                  ) : (
                                    <span>
                                      {transaction.category?.name ??
                                        (isUncategorizedSpending(transaction)
                                          ? UNCATEGORIZED_LABEL
                                          : "No category")}
                                    </span>
                                  )}
                                  <span
                                    className="inline-flex items-center gap-1"
                                    suppressHydrationWarning
                                  >
                                    •{" "}
                                    {formatDateUTC(
                                      getTransactionDate(transaction),
                                    )}
                                    {!transaction.occurredAt && (
                                      <MissingDateWarning />
                                    )}
                                    <ScheduledBadge transaction={transaction} />
                                  </span>
                                </p>
                              </div>
                            </div>
                            <div className="text-right">
                              <p
                                className={cn(
                                  "text-xs font-medium tabular-nums sm:text-sm",
                                  amountDisplay.colorClass,
                                )}
                              >
                                {amountDisplay.prefix}
                                {formatCurrency(Math.abs(transaction.amount))}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-5 text-center">
                      <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-gray-400">
                        <Receipt className="h-6 w-6" strokeWidth={1.5} />
                      </div>
                      <p className="text-sm text-gray-500">
                        No recent transactions
                      </p>
                      <p className="text-xs text-gray-400">
                        Start adding transactions to see them here
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Quick actions & tip: above recent activity on phones */}
              <div className="order-first space-y-3 sm:space-y-4 lg:order-none">
                <div className="space-y-2">
                  <h2 className="sr-only">Quick actions</h2>
                  <ActionRow
                    href="/transactions?new=transaction"
                    icon={Plus}
                    title="Add transaction"
                    description="Record a new expense"
                  />
                  <ActionRow
                    href="/budgets?new=event"
                    icon={Plus}
                    title="New event"
                    description="Budget a trip or one-off expense"
                  />
                  {currentBudget && (
                    <ActionRow
                      href={`/budgets/${currentBudget.id}`}
                      icon={ChevronRight}
                      title="Current budget"
                      description={currentBudget.name}
                    />
                  )}
                </div>

                {/* Financial Tips */}
                <div className="rounded-2xl border border-gray-200/70 bg-gradient-to-br from-secondary/10 to-accent/20 p-4 shadow-card sm:p-5">
                  <div className="mb-2 flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-secondary-600" />
                    <h3 className="text-sm font-semibold text-gray-900">
                      Financial tip
                    </h3>
                  </div>
                  <p className="text-xs text-gray-600">
                    {totalIncome <= 0
                      ? totalSpent > 0
                        ? "You have spending but no income recorded for this period. Add your income to see what's left."
                        : "Add your income and spending to see how this period is going."
                      : spendingPercentage > 100
                        ? "You've spent more than you earned this period. Look for non-essential spending to cut back."
                        : spendingPercentage > 75
                          ? "You've spent most of this period's income. Keep an eye on spending to stay on track."
                          : "Your spending is within your income. Keep it up."}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
