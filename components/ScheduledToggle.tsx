"use client";

import SwitchTrack from "@/components/SwitchTrack";
import { cn } from "@/lib/utils";
import { useIncludeScheduled } from "@/lib/utils/hooks";

/** Switch for counting scheduled (future-dated) transactions in every total. */
export default function ScheduledToggle({ className }: { className?: string }) {
  const [includeScheduled, setIncludeScheduled] = useIncludeScheduled();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={includeScheduled}
      onClick={() => setIncludeScheduled(!includeScheduled)}
      className={cn(
        "inline-flex min-h-11 shrink-0 items-center gap-2 text-sm font-medium text-gray-700",
        className,
      )}
    >
      Include scheduled
      <SwitchTrack checked={includeScheduled} />
    </button>
  );
}
