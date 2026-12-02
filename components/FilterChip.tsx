/** A pill toggle inside a filters modal. */
export default function FilterChip({
  isActive,
  onClick,
  children,
}: {
  isActive: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={isActive}
      className={`tap-target rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors duration-200 ${
        isActive
          ? "bg-secondary text-secondary-foreground"
          : "bg-surface-muted text-gray-600 hover:bg-gray-200"
      }`}
    >
      {children}
    </button>
  );
}
