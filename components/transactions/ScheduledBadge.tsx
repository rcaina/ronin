import { CalendarClock } from "lucide-react";
import { getScheduledCutoff, isScheduled } from "@/lib/utils/scheduled";

/** "Scheduled" chip for a transaction dated after today; renders nothing otherwise. */
export default function ScheduledBadge({
  transaction,
}: {
  transaction: { occurredAt?: string | Date | null };
}) {
  if (!isScheduled(transaction, getScheduledCutoff())) return null;
  return (
    <span
      className="inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700"
      title="Dated after today"
    >
      <CalendarClock className="h-3 w-3" />
      Scheduled
    </span>
  );
}
