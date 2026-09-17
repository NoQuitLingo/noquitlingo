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
      className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors enabled:hover:bg-surface-raisedHover enabled:hover:text-text-primary enabled:active:bg-action-secondary-bgHover focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:pointer-events-none disabled:opacity-50 ${className}`}
    >
      <BackChevronIcon aria-hidden="true" className="h-5 w-5" />
    </button>
  );
}
