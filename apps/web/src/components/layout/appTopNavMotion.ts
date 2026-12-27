import type { NavigationIconId } from "@noquitlingo/shared/navigation-icon-motion";

export interface TopNavMotionSelection {
  tab: NavigationIconId;
  sequence: number;
  fromLocationKey: string;
  requestedAt: number;
}

// Headers are route-owned. Keep only a short-lived, one-shot selection handoff,
// not persistent UI state, so the destination can animate without delaying routing.
let selection: TopNavMotionSelection | null = null;
let sequence = 0;
let consumedSequence = 0;
const listeners = new Set<() => void>();

export function requestTopNavMotion(
  tab: NavigationIconId,
  fromLocationKey: string,
) {
  selection = {
    tab,
    sequence: ++sequence,
    fromLocationKey,
    requestedAt: Date.now(),
  };
  listeners.forEach((listener) => listener());
}

export function subscribeTopNavMotion(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTopNavMotionSelection() {
  return selection;
}

export function getServerTopNavMotionSelection() {
  return null;
}

export function consumeTopNavMotion(request: TopNavMotionSelection): boolean {
  if (
    selection !== request ||
    consumedSequence === request.sequence ||
    Date.now() - request.requestedAt > 5_000
  ) {
    return false;
  }
  consumedSequence = request.sequence;
  return true;
}
