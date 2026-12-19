import { useSyncExternalStore } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  ApiError,
  authService,
  CLIENT_CAPABILITIES_TIMEOUT_MS,
  readClientCapabilities,
  SpeechSynthesisApiError,
  type ClientCapabilities,
} from "@lumoralingo/api";

type Admission = { readonly scope: string | null; readonly epoch: number };

type CapabilitiesOwner = {
  scope: string;
  verificationOnly: boolean;
  current: () => boolean;
  controller: AbortController;
  // undefined until the first read settles; null means unavailable.
  capabilities: ClientCapabilities | null | undefined;
  readAfter: number;
  flight?: Promise<ClientCapabilities | null>;
  refreshing?: boolean;
};

const freshForMs = 60_000;
const retryAfterMs = 5_000;
const listeners = new Set<() => void>();
let owner: CapabilitiesOwner | null = null;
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

function replaceOwner(scope: string | null, verificationOnly = false) {
  owner?.controller.abort();
  owner = scope
    ? {
        scope,
        verificationOnly,
        current: authService.captureLocalAdmissionGuard(),
        controller: new AbortController(),
        capabilities: undefined,
        readAfter: 0,
      }
    : null;
  publish();
  if (listeners.size) void ensureClientCapabilities();
}

/** Called after the learning cache is withdrawn. Verification is not a cache admission. */
export function setVerificationOnlyClientScope(scope: string | null) {
  if (!unbind) return;
  if (scope) {
    if (scope !== authService.getSessionScope()) return;
    if (owner?.verificationOnly && currentOwner()?.scope === scope) return;
  } else if (!owner?.verificationOnly) return;
  replaceOwner(scope, true);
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
    replaceOwner(next.scope);
  };
  const unsubscribe = source.subscribe(reconcile);
  const offRetirement = authService.subscribeRuntimeRetirement(() => {
    if (!owner) return;
    // Expiry retires HTTP permissions even when local files remain admitted.
    // A later token notification can resume that same local owner.
    const retained = currentOwner();
    owner.controller.abort();
    owner = retained
      ? {
          ...retained,
          controller: new AbortController(),
          capabilities: null,
          flight: undefined,
          readAfter: Infinity,
        }
      : null;
    publish();
  });
  const offToken = authService.subscribeAccessToken((token) => {
    // An account can become admitted before its credentials are ready.
    const active = currentOwner();
    if (!token || !active) return;
    active.readAfter = 0;
    if (active.flight) restartRead(active);
    else if (listeners.size) void ensureClientCapabilities();
  });
  const dispose = () => {
    unsubscribe();
    offRetirement();
    offToken();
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

export function getClientCapabilitiesSnapshot() {
  const active = currentOwner();
  return active ? active.capabilities : null;
}

// An older background read cannot settle a refresh requested after a permission
// change. All waiters follow the replacement, including an in-flight token renewal.
function restartRead(active: CapabilitiesOwner) {
  active.controller.abort();
  active.controller = new AbortController();
}

async function read(
  active: CapabilitiesOwner,
): Promise<ClientCapabilities | null> {
  const deadline = performance.now() + CLIENT_CAPABILITIES_TIMEOUT_MS;
  let capabilities: ClientCapabilities | null = null;
  // Allow one replacement, not a new deadline on every token renewal.
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = active.controller.signal;
    const remainingMs = Math.ceil(deadline - performance.now());
    if (remainingMs <= 0) break;
    try {
      capabilities = await readClientCapabilities(
        active.scope,
        signal,
        remainingMs,
      );
    } catch {
      // Fail closed; explicitly retryable regardless of the normal backoff.
    }
    if (currentOwner() !== active) return null;
    if (!signal.aborted) break;
    capabilities = null;
  }
  if (capabilities && active.verificationOnly) {
    // Verification may finish on another device before /me admits learning.
    capabilities = {
      ...capabilities,
      features: { feedback: capabilities.features.feedback },
    };
  }
  active.flight = undefined;
  active.capabilities = capabilities;
  active.readAfter = Date.now() + (capabilities ? freshForMs : retryAfterMs);
  publish();
  return capabilities;
}

async function requestCapabilities(
  refresh: boolean,
): Promise<ClientCapabilities | null> {
  const active = currentOwner();
  if (!active || active.readAfter === Infinity) return null;
  if (active.flight) {
    if (refresh && !active.refreshing && active.capabilities) {
      active.refreshing = true;
      restartRead(active);
    }
    return active.flight;
  }
  if (!refresh && Date.now() < active.readAfter)
    return active.capabilities ?? null;
  active.refreshing = refresh;
  active.flight = read(active);
  if (active.capabilities === null) {
    active.capabilities = undefined;
    publish();
  }
  return active.flight;
}

export function ensureClientCapabilities(): Promise<ClientCapabilities | null> {
  return requestCapabilities(false);
}

/** Bypass freshness after a rejected choice or an explicit retry. Never replay the action. */
export function refreshClientCapabilities(): Promise<ClientCapabilities | null> {
  return requestCapabilities(true);
}

/** Observe a single submitted action. Refresh only the originating account's
 * offers, never retry the operation or swallow the original application error. */
export async function refreshCapabilitiesOnRejection<T>(
  action: Promise<T>,
): Promise<T> {
  const active = currentOwner();
  try {
    return await action;
  } catch (error) {
    if (
      active?.capabilities &&
      currentOwner() === active &&
      ((error instanceof ApiError &&
        (error.code === "feature.unavailable" ||
          error.code === "feedback.unavailable" ||
          error.code === "content.ocr.unavailable")) ||
        (error instanceof SpeechSynthesisApiError &&
          (error.code === "speech.synthesis.disabled" ||
            error.code === "speech.synthesis.provider.not.configured" ||
            error.code === "speech.synthesis.capability.unsupported")))
    )
      void refreshClientCapabilities();
    throw error;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const offFocus = focusManager.subscribe((focused) => {
      if (focused) void ensureClientCapabilities();
    });
    const offOnline = onlineManager.subscribe((online) => {
      // A real reconnect invalidates the short failure backoff, not a fresh offer.
      if (online)
        void requestCapabilities(getClientCapabilitiesSnapshot() === null);
    });
    stopLifecycle = () => {
      offFocus();
      offOnline();
    };
  }
  void ensureClientCapabilities();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopLifecycle?.();
      stopLifecycle = undefined;
    }
  };
}

const noSubscription = () => () => {};
const noCapabilities = () => null;

/** Undefined while loading; null without admission or after an unsuccessful read. */
export function useClientCapabilities(enabled = true) {
  return useSyncExternalStore(
    enabled ? subscribe : noSubscription,
    enabled ? getClientCapabilitiesSnapshot : noCapabilities,
    noCapabilities,
  );
}

const unavailable = () => false;
const readyWithoutOwner = () => true;

/** A guarded route can wait for the first answer without exposing opt-ins. */
export function useClientPolicyReady(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => getClientCapabilitiesSnapshot() !== undefined,
    readyWithoutOwner,
  );
}

export function useClientPolicyFlag(
  select: (capabilities: ClientCapabilities | null) => boolean,
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => select(getClientCapabilitiesSnapshot() ?? null),
    unavailable,
  );
}
