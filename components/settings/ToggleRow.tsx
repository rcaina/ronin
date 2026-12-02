"use client";

import SwitchTrack from "@/components/SwitchTrack";

// A single on/off row: label + description on the left, pill switch on the
// right. See DESIGN.md §7 "Toggle rows". Shared by FeatureToggles and the
// Notifications settings tab so every settings toggle looks identical.
export default function ToggleRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="text-sm font-medium text-gray-900">{label}</p>
        <p className="mt-0.5 text-xs text-gray-500">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={onChange}
        className={`inline-flex shrink-0 rounded-full ${
          disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
        }`}
      >
        <SwitchTrack checked={checked} />
      </button>
    </div>
  );
}
