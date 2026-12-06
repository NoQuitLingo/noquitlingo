import { RotateCcw } from "lucide-react";

export function RetryIconButton({
  label,
  onClick,
  disabled,
  describedBy,
  description,
  compact = false,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  describedBy?: string;
  description?: string;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-describedby={describedBy}
      aria-description={description}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 ${compact ? "size-6" : "size-9"}`}
    >
      <RotateCcw
        className={compact ? "size-3.5" : "size-4"}
        aria-hidden="true"
      />
    </button>
  );
}
