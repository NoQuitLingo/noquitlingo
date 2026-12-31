import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  ApiError,
  AuthRuntimeChangedError,
  AuthSessionExpiredError,
  authService,
  InvalidClientCapabilitiesError,
  isClientCapabilities,
  nextCapabilityRequestId,
  type VerifiedUserAdmission,
  CLIENT_CAPABILITIES_TIMEOUT_MS,
  readClientCapabilities,
  RequestTimeoutError,
  SpeechSynthesisApiError,
  type ClientCapabilities,
} from "@noquitlingo/api";

type Admission = { readonly scope: string | null; readonly epoch: number };

type CapabilitiesOwner = {
  scope: string;
  verificationOnly: boolean;
  current: () => boolean;
  controller: AbortController;
  // Only the first pending read is undefined. Recovery never re-enters loading.
  capabilities: ClientCapabilities | null | undefined;
  requestId: number;
  expiresAt: number;
  revision?: symbol;
  expiryTimer?: ReturnType<typeof setTimeout>;
  failures: number;
  transient?: boolean;
  // Undefined before discovery; false closes recovery for this admission.
  initiallyOffline?: boolean;
  readAfter: number;
  limitedUntil: number;
  retryTimer?: ReturnType<typeof setTimeout>;
  flight?: Promise<ClientCapabilities | null>;
  refreshing?: boolean;
};

const freshForMs = 60_000;
const maxAgeMs = 5 * 60_000;
const retryDelays = [2_000, 5_000, 15_000];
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

function retireOwner() {
  if (!owner) return;
  clearTimeout(owner.expiryTimer);
  clearTimeout(owner.retryTimer);
  owner.controller.abort();
  owner = null;
}

function replaceOwner(
  scope: string | null,
  verificationOnly = false,
  suspended = false,
) {
  retireOwner();
  if (scope) {
    owner = {
      scope,
      verificationOnly,
      current: authService.captureLocalAdmissionGuard(),
      controller: new AbortController(),
      capabilities: suspended ? null : undefined,
      initiallyOffline: suspended ? false : undefined,
      requestId: 0,
      expiresAt: 0,
      failures: 0,
      readAfter: suspended ? Infinity : 0,
      limitedUntil: 0,
    };
  }
  publish();
  // Publication also binds the cache. Let the same turn seed a fresh /me offer
  // before existing subscribers start a redundant discovery read.
  const active = owner;
  if (active && !suspended && listeners.size) {
    queueMicrotask(() => {
      if (listeners.size && currentOwner() === active)
        void ensureClientCapabilities();
    });
  }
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
    replaceOwner(retained?.scope ?? null, retained?.verificationOnly, true);
  });
  const offToken = authService.subscribeAccessToken((token, source) => {
    // An account can become admitted before its credentials are ready.
    const active = currentOwner();
    if (!token || !active) return;
    // A late renewal can outlive the discovery deadline. It must not reset
    // backoff or open a new retry budget for the request that triggered it.
    if (source !== "renewal" || active.readAfter === Infinity) {
      active.readAfter = 0;
      active.failures = 0;
    }
    if (active.flight) restartRead(active);
    else if (listeners.size && !active.failures)
      void ensureClientCapabilities();
  });
  const dispose = () => {
    unsubscribe();
    offRetirement();
    offToken();
    if (unbind !== dispose) return;
    unbind = undefined;
    retireOwner();
    publish();
  };
  unbind = dispose;
  reconcile();
  return dispose;
}

function usable(active: CapabilitiesOwner) {
  // Native timers may be suspended while the app is in the background.
  if (active.capabilities && Date.now() >= active.expiresAt) return null;
  return active.capabilities;
}

export function getClientCapabilitiesSnapshot() {
  const active = currentOwner();
  return active ? usable(active) : null;
}

function canReachServer() {
  return onlineManager.isOnline() || authService.hasHostLocalSubject();
}

function accept(
  active: CapabilitiesOwner,
  value: ClientCapabilities,
  requestId: number,
) {
  clearTimeout(active.retryTimer);
  clearTimeout(active.expiryTimer);
  active.requestId = requestId;
  // An equivalent refresh might not commit to a backgrounded React tree
  // before expiry. Keep its continuity token unless the offer changed.
  if (
    !active.capabilities ||
    JSON.stringify(active.capabilities.features) !==
      JSON.stringify(value.features)
  )
    active.revision = Symbol();
  active.failures = 0;
  active.initiallyOffline = false;
  // Verification may finish on another device before /me admits learning.
  active.capabilities = active.verificationOnly
    ? { ...value, features: { feedback: value.features.feedback } }
    : value;
  const now = Date.now();
  active.readAfter = now + freshForMs;
  active.expiresAt = now + maxAgeMs;
  // Give a healthy, continuously mounted UI one read before hard expiry.
  // After a failure only the bounded retry budget may schedule network work.
  active.expiryTimer = setTimeout(() => {
    if (currentOwner() !== active) return;
    active.expiryTimer = setTimeout(
      () => {
        if (currentOwner() !== active) return;
        active.capabilities = null;
        publish();
      },
      Math.max(0, active.expiresAt - Date.now()),
    );
    if (!active.failures && listeners.size && focusManager.isFocused())
      void ensureClientCapabilities();
  }, maxAgeMs - CLIENT_CAPABILITIES_TIMEOUT_MS);
  publish();
}

/** Only a fresh canonical profile may seed the already published admission. */
export function adoptProfileCapabilities(admission: VerifiedUserAdmission) {
  const active = currentOwner();
  const offer = admission.capabilities;
  if (
    !active ||
    active.readAfter === Infinity ||
    !offer ||
    !admission.user?.is_active ||
    authService.hasHostLocalSubject() ||
    admission.scope !== active.scope ||
    !admission.isCurrent() ||
    offer.requestId <= active.requestId ||
    !isClientCapabilities(offer.value)
  )
    return;
  accept(active, offer.value, offer.requestId);
}

function retryAfter(error: ApiError) {
  const value = error.response?.headers.get("Retry-After")?.trim();
  if (!value) return 0;
  const until = /^\d+$/.test(value)
    ? Date.now() + Number(value) * 1000
    : Date.parse(value);
  return Number.isFinite(until) ? until : 0;
}

function hasPendingRetry(active: CapabilitiesOwner) {
  return (
    active.transient &&
    active.failures > 0 &&
    active.failures <= retryDelays.length
  );
}

function armRetry(active: CapabilitiesOwner, now: number) {
  // Reuse the gate's clock sample. An early timer can cross the deadline
  // between checking readAfter and arming the remaining millisecond.
  const remaining = active.readAfter - now;
  if (
    !listeners.size ||
    !hasPendingRetry(active) ||
    remaining <= 0 ||
    remaining > 2_147_483_647
  )
    return;
  clearTimeout(active.retryTimer);
  active.retryTimer = setTimeout(() => {
    if (currentOwner() === active && listeners.size && focusManager.isFocused())
      void requestCapabilities("retry");
  }, remaining);
}

function failed(active: CapabilitiesOwner, error: unknown, requestId: number) {
  const delay = retryDelays[active.failures++];
  const transient =
    error instanceof ApiError
      ? error.status === 408 || error.status === 429 || error.isServerError()
      : !(
          error instanceof InvalidClientCapabilitiesError ||
          error instanceof SyntaxError ||
          error instanceof AuthSessionExpiredError ||
          error instanceof AuthRuntimeChangedError
        );
  // A proxy can block this path with a generic 403. Only an actual account
  // rejection (or auth retirement) withdraws authority, not that transport error.
  if (
    error instanceof AuthSessionExpiredError ||
    (error instanceof ApiError &&
      [401, 403].includes(error.status) &&
      error.code.startsWith("auth."))
  ) {
    active.requestId = requestId;
    active.capabilities = null;
    active.revision = undefined;
    clearTimeout(active.expiryTimer);
  }
  const now = Date.now();
  active.transient = transient;
  // A later transport failure must not undo an earlier denial or invalid reply.
  if (active.initiallyOffline !== false)
    active.initiallyOffline =
      error instanceof TypeError ||
      error instanceof RequestTimeoutError ||
      (error instanceof ApiError &&
        (error.status === 408 || error.isServerError()));
  const retry = transient && delay !== undefined;
  active.readAfter = Math.max(
    active.limitedUntil,
    now +
      (retry ? Math.round(delay * (0.9 + Math.random() * 0.2)) : freshForMs),
  );
  active.capabilities = usable(active) ?? null;
  armRetry(active, now);
  publish();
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
  let failure: unknown;
  let requestId = 0;
  // Allow one replacement, not a new deadline on every token renewal.
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = active.controller.signal;
    const remainingMs = Math.ceil(deadline - performance.now());
    if (remainingMs <= 0) break;
    requestId = nextCapabilityRequestId();
    let value: ClientCapabilities | undefined;
    try {
      value = await readClientCapabilities(active.scope, signal, remainingMs);
    } catch (error) {
      failure = error;
      if (
        error instanceof ApiError &&
        (error.status === 429 || error.status === 503)
      )
        active.limitedUntil = Math.max(active.limitedUntil, retryAfter(error));
    }
    if (currentOwner() !== active) return null;
    if (signal.aborted) {
      failure = new AuthRuntimeChangedError();
      continue;
    }
    active.flight = undefined;
    if (requestId < active.requestId) return usable(active) ?? null;
    if (value) {
      accept(active, value, requestId);
      return usable(active) ?? null;
    }
    break;
  }
  active.flight = undefined;
  if (requestId >= active.requestId) failed(active, failure, requestId);
  return usable(active) ?? null;
}

async function requestCapabilities(
  reason: "ensure" | "refresh" | "retry" | "resume",
): Promise<ClientCapabilities | null> {
  const active = currentOwner();
  if (!active || active.readAfter === Infinity) return null;
  const refresh = reason === "refresh";
  if (active.flight) {
    if (refresh && !active.refreshing && usable(active)) {
      active.refreshing = true;
      restartRead(active);
    }
    return active.flight;
  }
  const now = Date.now();
  if (
    !canReachServer() ||
    now < active.limitedUntil ||
    (!refresh &&
      now < active.readAfter &&
      !(reason === "resume" && active.failures && active.transient))
  ) {
    if (canReachServer()) armRetry(active, now);
    if (active.capabilities === undefined) {
      active.initiallyOffline = !canReachServer();
      active.capabilities = null;
      publish();
    }
    return usable(active) ?? null;
  }
  clearTimeout(active.retryTimer);
  // A mount can claim a due retry before its timer runs. It is still the
  // same outage, not a new budget.
  if (refresh || reason === "resume" || !hasPendingRetry(active))
    active.failures = 0;
  active.refreshing = refresh;
  active.flight = read(active);
  return active.flight;
}

export function ensureClientCapabilities(): Promise<ClientCapabilities | null> {
  return requestCapabilities("ensure");
}

/** Bypass freshness after a rejected choice. Never replay the action. */
export function refreshClientCapabilities(): Promise<ClientCapabilities | null> {
  return requestCapabilities("refresh");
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
      if (focused) void requestCapabilities("resume");
    });
    const offOnline = onlineManager.subscribe((online) => {
      if (online && focusManager.isFocused())
        void requestCapabilities("resume");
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
      clearTimeout(owner?.retryTimer);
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

const getRevision = () => currentOwner()?.revision ?? null;

/**
 * Keep only the fact that this mounted workflow saw an offer. Never retain the
 * payload past expiry or transfer that permission to a new route/session.
 * Device support, opt-ins and actual authorization must be checked separately.
 */
export function useContinuingClientOffer(
  offered: boolean,
  key: string | number | null,
) {
  const revision = useSyncExternalStore(
    key === null ? noSubscription : subscribe,
    getRevision,
    noCapabilities,
  );
  const previous = useRef<{ revision: symbol; key: string | number } | null>(
    null,
  );
  const continued =
    key !== null &&
    revision !== null &&
    previous.current?.revision === revision &&
    previous.current.key === key &&
    getClientCapabilitiesSnapshot() === null;
  useLayoutEffect(() => {
    if (!continued)
      previous.current =
        offered && key !== null && revision ? { revision, key } : null;
  }, [offered, key, revision, continued]);
  return offered || continued;
}

/** An active session may outlive its display hint. Stop it synchronously on a
 * new restriction or a retired admission, including changes batched by React. */
export function watchClientOffer(
  offered: (snapshot: ClientCapabilities) => boolean,
  withdraw: () => void,
) {
  const active = currentOwner();
  return subscribe(() => {
    if (
      !active ||
      currentOwner() !== active ||
      !active.revision ||
      (active.capabilities && !offered(active.capabilities))
    )
      withdraw();
  });
}

/** Only for reopening already-owned local data. Never grants a feature offer.
 * An explicit decision, invalid response, or retirement is not an outage. */
export function useInitialClientPolicyOutage() {
  return useSyncExternalStore(
    subscribe,
    () => {
      const active = currentOwner();
      return Boolean(
        active?.initiallyOffline &&
        !active.verificationOnly &&
        active.capabilities === null,
      );
    },
    unavailable,
  );
}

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
