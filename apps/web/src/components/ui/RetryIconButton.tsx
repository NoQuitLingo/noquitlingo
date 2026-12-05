import { RotateCcw } from "lucide-react";

export function RetryIconButton({
  label,
  onClick,
  disabled,
  describedBy,
  description,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  describedBy?: string;
  description?: string;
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
      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
    >
      <RotateCcw className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}
