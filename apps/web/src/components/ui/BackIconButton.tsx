import type { ButtonHTMLAttributes } from "react";

import { BackChevronIcon } from "./DirectionalIcons";

export interface BackIconButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-label" | "children" | "type"
> {
  label: string;
}

export function BackIconButton({
  label,
  className = "",
  ...props
}: BackIconButtonProps) {
  return (
    <button
      {...props}
      type="button"
      aria-label={label}
      className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-surface-raised hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
    >
      <BackChevronIcon aria-hidden="true" className="h-5 w-5" />
    </button>
  );
}
