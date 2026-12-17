import { useLayoutEffect } from "react";

// A native sheet can cover the root overlay without a navigation or AppState
// change. Notify on presentation only: dismissing it must never restart capture.
const listeners = new Set<() => void>();

export function useNativePresentation(visible: boolean) {
  useLayoutEffect(() => {
    if (visible) listeners.forEach((listener) => listener());
  }, [visible]);
}

export function subscribeToNativePresentations(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
