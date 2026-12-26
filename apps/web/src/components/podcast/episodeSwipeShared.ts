import type { MouseEventHandler, PointerEventHandler, ReactNode } from "react";

export interface SwipeAction {
  icon: ReactNode;
  onClick: MouseEventHandler<HTMLButtonElement>;
  onContextMenu?: MouseEventHandler<HTMLButtonElement>;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
  onPointerUp?: PointerEventHandler<HTMLButtonElement>;
  onPointerLeave?: PointerEventHandler<HTMLButtonElement>;
  onPointerCancel?: PointerEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
  title?: string;
  show?: boolean;
}

export const SWIPE_HINT_KEY = "example-test-token-c6ef0c78d772"; // gitleaks:allow -- local-storage key

export function shouldShowSwipeHint(): boolean {
  if (typeof window === "undefined") return false;
  return !localStorage.getItem(SWIPE_HINT_KEY);
}
