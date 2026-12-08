import { Edit, Trash2, CopyIcon, Check } from "lucide-react";
import { getLimitUsed, isCreditCard, type Card } from "@/lib/utils/cards";
import { formatCurrency, roundToCents } from "@/lib/utils";
import { getSelectableTileProps } from "@/lib/utils/selection";

interface CardProps {
  card: Card;
  onEdit?: (card: Card) => void;
  onCopy?: (card: Card) => void;
  onDelete?: (card: Card) => void;
  canEdit?: boolean;
  onClick?: (card: Card) => void;
  general?: boolean;
  /** Show a credit card's balance beside Spent; only differs when Spent covers one month. */
  showBalance?: boolean;
  /**
   * Selection mode (e.g. for merging cards). While true the normal
   * click-through and edit/copy/delete actions are suppressed in favor of a
   * checkbox; only cards the user can edit (their own) are selectable —
   * others render dimmed and disabled.
   */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (card: Card) => void;
}

const getUtilizationPercentage = (
  amountSpent: number,
  spendingLimit?: number,
) => {
  if (!spendingLimit) return 0;
  return (amountSpent / spendingLimit) * 100;
};

const getUtilizationColor = (percentage: number) => {
  if (percentage > 80) return "text-red-600";
  if (percentage > 60) return "text-amber-600";
  return "text-green-600";
};

const CardComponent = ({
  card,
  onEdit,
  onCopy,
  onDelete,
  canEdit = true,
  onClick,
  general = false,
  showBalance = false,
  selectable = false,
  selected = false,
  onToggleSelect,
}: CardProps) => {
  // In selection mode only the user's own cards can be picked; others render
  // dimmed and inert instead of navigating or exposing edit/copy/delete.
  const isSelectDisabled = selectable && !canEdit;
  const limitUsed = getLimitUsed(card);

  const selectionProps = getSelectableTileProps({
    selectionMode: selectable,
    selected,
    disabled: isSelectDisabled,
    label: `Select ${card.name}`,
    onToggle: () => onToggleSelect?.(card),
    onActivate: onClick ? () => onClick(card) : undefined,
  });

  return (
    <div
      {...selectionProps}
      className={`card-interactive group relative flex h-full flex-col overflow-hidden ${
        selectable ? "" : "cursor-pointer"
      } ${!card.isActive && !selectable ? "opacity-60" : ""} ${
        selectable && selected ? "ring-2 ring-secondary" : ""
      } ${
        isSelectDisabled
          ? "cursor-not-allowed opacity-50"
          : selectable
            ? "cursor-pointer"
            : ""
      }`}
    >
      {/* Card face — styled like a physical payment card */}
      <div className={`relative overflow-hidden ${card.color} p-5 text-white`}>
        {/* Soft decorative shapes */}
        <div className="pointer-events-none absolute -right-10 -top-16 h-40 w-40 rounded-full bg-white/10" />
        <div className="pointer-events-none absolute -bottom-20 -left-8 h-36 w-36 rounded-full bg-black/10" />

        <div className="relative mb-6 flex items-center justify-between">
          <div className="flex min-w-0 items-center">
            <span className="truncate text-xs font-semibold uppercase tracking-widest text-white/90">
              {card.type.replace("_", " ")}
            </span>
          </div>
          {selectable ? (
            <div
              aria-hidden="true"
              className={`flex h-6 w-6 items-center justify-center rounded-full border-2 transition-all duration-200 ${
                isSelectDisabled
                  ? "border-white/30 bg-white/10"
                  : selected
                    ? "border-secondary bg-secondary text-secondary-foreground"
                    : "border-white/60 bg-white/10"
              }`}
            >
              {selected && !isSelectDisabled && <Check className="h-4 w-4" />}
            </div>
          ) : (
            <div className="flex items-center gap-1">
              <button
                type="button"
                className={`tap-target rounded-lg p-1.5 transition-all duration-200 ${
                  canEdit
                    ? "opacity-100 hover:bg-white/20 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100"
                    : "cursor-not-allowed opacity-50"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (canEdit) {
                    onCopy?.(card);
                  }
                }}
                title={canEdit ? "Copy" : "Only owner can edit"}
                disabled={!canEdit}
              >
                <CopyIcon className="h-4 w-4" />
              </button>

              {canEdit && (
                <button
                  type="button"
                  className="tap-target rounded-lg p-1.5 opacity-100 transition-all duration-200 hover:bg-white/20 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit?.(card);
                  }}
                  title="Edit"
                >
                  <Edit className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                className={`tap-target rounded-lg p-1.5 transition-all duration-200 ${
                  canEdit
                    ? "opacity-100 hover:bg-white/20 hover:text-red-200 lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100"
                    : "cursor-not-allowed opacity-50"
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (canEdit) {
                    onDelete?.(card);
                  }
                }}
                title={canEdit ? "Delete card" : "Only owner can edit"}
                disabled={!canEdit}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>

        <div className="relative mb-5 flex items-center gap-3">
          {/* Chip */}
          <div className="h-7 w-9 shrink-0 rounded-md bg-gradient-to-br from-accent-100 to-accent-500 shadow-soft">
            <div className="mx-auto mt-2 h-3 w-6 rounded-sm border border-primary-950/30" />
          </div>

          {/* Right-aligned so a narrow tile clips the leading dots, never the digits */}
          {card.lastFourDigits && (
            <div className="flex min-w-0 flex-1 justify-end overflow-hidden whitespace-nowrap font-mono text-sm tracking-widest text-white/90">
              •••• •••• •••• {card.lastFourDigits}
            </div>
          )}
        </div>

        {/* Card holder */}
        <div className="relative flex items-end justify-between">
          <div>
            <div className="text-[10px] font-medium uppercase tracking-widest text-white/70">
              Owner
            </div>
            <div className="text-sm font-semibold tracking-wide">
              {card.user}
            </div>
          </div>
        </div>
      </div>

      {/* Card Info */}
      <div className="flex-1 p-5">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold tracking-tight text-gray-900">
            {card.name}
          </h3>
          <div className="flex items-center gap-1.5">
            {/* In selection mode the dimmed treatment alone is ambiguous
                (inactive cards also dim), so label non-owned cards
                explicitly. */}
            {isSelectDisabled && (
              <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700">
                Not yours
              </span>
            )}
            {/* Status Badge */}
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                card.isActive
                  ? "bg-green-50 text-green-700"
                  : "bg-gray-100 text-gray-600"
              }`}
            >
              {card.isActive ? "Active" : "Inactive"}
            </span>
          </div>
        </div>

        {/* Balance and Limit */}
        <div className="space-y-3">
          <div className="space-y-1.5">
            {card.spendingLimit && (
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-500">Limit</span>
                <span className="font-semibold tabular-nums text-gray-900">
                  {formatCurrency(card.spendingLimit)}
                </span>
              </div>
            )}
            {!general && (
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-500">Spent</span>
                <span className="font-semibold tabular-nums text-gray-900">
                  {formatCurrency(card.amountSpent)}
                </span>
              </div>
            )}
            {showBalance && isCreditCard(card) && (
              <div className="flex items-center justify-between text-sm">
                <span className="text-gray-500">Balance</span>
                <span className="font-semibold tabular-nums text-gray-900">
                  {formatCurrency(card.balance)}
                </span>
              </div>
            )}
            {card.spendingLimit &&
              !general &&
              (() => {
                const available = roundToCents(card.spendingLimit - limitUsed);
                return (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-gray-500">Available</span>
                    <span
                      className={`font-semibold tabular-nums ${
                        available >= 0 ? "text-green-600" : "text-red-600"
                      }`}
                    >
                      {formatCurrency(available)}
                    </span>
                  </div>
                );
              })()}
          </div>

          {/* Utilization Bar */}
          {card.spendingLimit && !general && (
            <div>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="font-medium text-gray-500">Utilization</span>
                <span
                  className={`font-medium tabular-nums ${getUtilizationColor(
                    getUtilizationPercentage(limitUsed, card.spendingLimit),
                  )}`}
                >
                  {getUtilizationPercentage(
                    limitUsed,
                    card.spendingLimit,
                  ).toFixed(1)}
                  %
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-gray-100">
                <div
                  className={`h-full rounded-full transition-all duration-500 ease-out ${
                    getUtilizationPercentage(limitUsed, card.spendingLimit) > 80
                      ? "bg-red-500"
                      : getUtilizationPercentage(
                            limitUsed,
                            card.spendingLimit,
                          ) > 60
                        ? "bg-amber-500"
                        : "bg-green-500"
                  }`}
                  style={{
                    width: `${Math.min(
                      getUtilizationPercentage(limitUsed, card.spendingLimit),
                      100,
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CardComponent;
export type { Card as CardData };
