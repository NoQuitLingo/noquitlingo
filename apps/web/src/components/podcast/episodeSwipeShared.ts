import type { ReactNode } from "react";

export interface SwipeAction {
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  title?: string;
  show?: boolean;
}

export const SWIPE_HINT_KEY = "example-test-token-c6ef0c78d772";

export function shouldShowSwipeHint(): boolean {
  if (typeof window === "undefined") return false;
  return !localStorage.getItem(SWIPE_HINT_KEY);
}
