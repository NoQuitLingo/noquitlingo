import { useSyncExternalStore } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  authService,
  readClientPolicy,
  type ClientPolicy,
} from "@lumoralingo/api";

type Admission = { readonly scope: string | null; readonly epoch: number };

type PolicyOwner = {
  scope: string;
  current: () => boolean;
  controller: AbortController;
  // undefined until the first read settles; null means unavailable.
  policy: ClientPolicy | null | undefined;
  readAfter: number;
  flight?: Promise<ClientPolicy | null>;
};

const freshForMs = 60_000;
const retryAfterMs = 5_000;
const listeners = new Set<() => void>();
let owner: PolicyOwner | null = null;
let unbind: (() => void) | undefined;
let stopLifecycle: (() => void) | undefined;

function currentOwner() {
  return owner?.current() && owner.scope === authService.getSessionScope()
    ? owner
    : null;
}

function publish() {
  listeners.forEach((listener) => listener());
}

/** Bind once at the renderer's admission seam. No preferences or disk cache. */
export function bindClientPolicyAdmission(source: {
  getAdmission(): Admission;
  subscribe(listener: () => void): () => void;
}): () => void {
  unbind?.();
  let previous: Admission | undefined;
  const reconcile = () => {
    const next = source.getAdmission();
    if (
      previous &&
      next.scope === previous.scope &&
      next.epoch === previous.epoch
    )
      return;
    previous = next;
    owner?.controller.abort();
    owner = next.scope
      ? {
          scope: next.scope,
          current: authService.captureLocalAdmissionGuard(),
          controller: new AbortController(),
          policy: undefined,
          readAfter: 0,
        }
      : null;
    publish();
    if (listeners.size > 0) void ensureClientPolicy();
  };
  const unsubscribe = source.subscribe(reconcile);
  const dispose = () => {
    unsubscribe();
    if (unbind !== dispose) return;
    unbind = undefined;
    owner?.controller.abort();
    owner = null;
    publish();
  };
  unbind = dispose;
  reconcile();
  return dispose;
}

export async function ensureClientPolicy(): Promise<ClientPolicy | null> {
  const active = currentOwner();
  if (!active) return null;
  if (active.flight) return active.flight;
  if (Date.now() < active.readAfter) return active.policy ?? null;

  active.flight = (async () => {
    let policy: ClientPolicy | null = null;
    let lifetime = freshForMs;
    try {
      policy = await readClientPolicy(active.scope, active.controller.signal);
    } catch {
      lifetime = retryAfterMs;
    }
    if (currentOwner() !== active) return null;
    active.policy = policy;
    active.readAfter = Date.now() + lifetime;
    publish();
    return policy;
  })().finally(() => {
    active.flight = undefined;
  });
  return active.flight;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const offFocus = focusManager.subscribe((focused) => {
      if (focused) void ensureClientPolicy();
    });
    const offOnline = onlineManager.subscribe((online) => {
      if (online) void ensureClientPolicy();
    });
    stopLifecycle = () => {
      offFocus();
      offOnline();
    };
  }
  void ensureClientPolicy();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopLifecycle?.();
      stopLifecycle = undefined;
    }
  };
}

const unavailable = () => false;
const readyWithoutOwner = () => true;

/** A guarded route can wait for the first answer without exposing opt-ins. */
export function useClientPolicyReady(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => {
      const active = currentOwner();
      return !active || active.policy !== undefined;
    },
    readyWithoutOwner,
  );
}

export function useClientPolicyFlag(
  select: (policy: ClientPolicy | null) => boolean,
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => select(currentOwner()?.policy ?? null),
    unavailable,
  );
}
