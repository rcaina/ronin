/** The pill switch from DESIGN.md §7; the enclosing button carries `role="switch"`. */
export default function SwitchTrack({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors duration-200 ease-out ${
        checked ? "bg-secondary" : "bg-gray-200"
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-soft transition-transform duration-200 ease-out ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </span>
  );
}
