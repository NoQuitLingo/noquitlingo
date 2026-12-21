import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  focusManager,
  onlineManager,
  type QueryClient,
} from "@tanstack/react-query";
import {
  aiConsentApi,
  ApiError,
  authService,
  type AiConsentChoice,
  type AiConsentFeature,
  type AiConsentRead,
} from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { getActionFailureDiagnostics } from "../utils/actionFailureFeedback";
import { aiPermissionsQueryKey } from "./useAiPermissions";

export type AiConsentStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  subscribe(listener: (key: string) => void): () => void;
  randomUUID(): string;
};

type Intent = {
  id: string;
  feature: AiConsentFeature;
  enabled: false;
  disclosure_version: string;
};

const displayKey = (scope: string) =>
  `ai-consent-display:v1::${encodeURIComponent(scope)}`;
const intentKey = (scope: string) =>
  `ai-consent-pending:v1::${encodeURIComponent(scope)}`;

function parseList<T>(raw: string | null): T[] {
  try {
    const value: unknown = raw && JSON.parse(raw);
    if (Array.isArray(value))
      return value.filter((row) => row && typeof row.feature === "string");
  } catch {
    // No usable local record.
  }
  return [];
}

export type AiConsentStore = ReturnType<typeof createAiConsentStore>;
export function createAiConsentStore(storage: AiConsentStorage) {
  // A full or blocked store must not prevent an Off tap from taking effect
  // now. Keep only unsaved withdrawals here, never approvals or display data.
  const temporary = new Map<string, Intent[]>();
  const observers = new Set<(scope: string) => void>();
  function subscribeTemporary(changed: (scope: string) => void) {
    observers.add(changed);
    return () => {
      observers.delete(changed);
    };
  }

  function setTemporary(scope: string, intents: Intent[]) {
    if (intents.length) temporary.set(scope, intents);
    else temporary.delete(scope);
    observers.forEach((changed) => changed(scope));
  }

  function read(key: string) {
    try {
      return storage.getItem(key);
    } catch {
      return undefined; // An unreadable queue is not proof of no veto.
    }
  }

  function useStoredValue(key: string | null) {
    const subscribe = useCallback(
      (listener: () => void) => {
        if (!key) return () => {};
        const subscription = storage.subscribe((changed) => {
          if (changed === key) listener();
        });
        return subscription;
      },
      [key],
    );
    const snapshot = useCallback(() => (key ? read(key) : null), [key]);
    return useSyncExternalStore(subscribe, snapshot, snapshot);
  }

  function useSeenAiDisclosure(scope: string | null) {
    const raw = useStoredValue(scope ? displayKey(scope) : null);
    return useMemo(() => parseList<AiConsentChoice>(raw ?? null), [raw]);
  }

  function withdrawals(raw: string | null | undefined, local: Intent[] = []) {
    // Older onboarding builds also stored opt-ins. Never replay them.
    const stored = parseList<Intent>(raw ?? null).filter(
      (row) => row.enabled === false,
    );
    return {
      readable: raw !== undefined,
      stored,
      pending: [...local, ...stored],
    };
  }

  function useAiConsentIntents(scope: string | null) {
    const raw = useStoredValue(scope ? intentKey(scope) : null);
    const snapshot = () => (scope ? temporary.get(scope) : undefined);
    const local = useSyncExternalStore(subscribeTemporary, snapshot, snapshot);
    return withdrawals(raw, local);
  }

  function withdrawalState(scope: string) {
    return withdrawals(read(intentKey(scope)), temporary.get(scope));
  }

  function readAiConsentIntents(scope: string) {
    return withdrawalState(scope).pending;
  }

  // Keep only the fields needed to render the previously seen switch and terms.
  // This display record must never populate the live permission query.
  function rememberAiConsentDisplay(scope: string, snapshot: AiConsentRead) {
    const key = displayKey(scope);
    const raw = JSON.stringify(snapshot.choices);
    try {
      if (storage.getItem(key) !== raw) storage.setItem(key, raw);
    } catch {
      // A blocked or full browser store must not break a successful query.
    }
  }

  async function withdraw(scope: string, choice: AiConsentChoice) {
    const busy = writes.has(scope);
    const { readable, stored } = withdrawalState(scope);
    const others = (rows: Intent[]) =>
      rows.filter((row) => row.feature !== choice.feature);
    const intent: Intent = {
      id: storage.randomUUID(),
      feature: choice.feature,
      enabled: false,
      disclosure_version: choice.disclosure_version,
    };
    let durable = false;
    if (readable) {
      try {
        storage.setItem(
          intentKey(scope),
          JSON.stringify([...others(stored), intent]),
        );
        durable = true;
      } catch {
        // Notify the same account-scoped sync writer even on quota failure.
      }
    }
    if (!durable)
      setTemporary(scope, [...others(temporary.get(scope) ?? []), intent]);

    // The subscription starts the first send synchronously on Web. Reflect
    // that attempt in Settings without waiting for a prior save or a retry.
    if (!busy) await writes.get(scope)?.catch(() => {});
    return (
      durable ||
      !readAiConsentIntents(scope).some((row) => row.id === intent.id)
    );
  }

  function acknowledge(scope: string, id: string) {
    const local = temporary.get(scope);
    if (local?.some((intent) => intent.id === id)) {
      setTemporary(
        scope,
        local.filter((intent) => intent.id !== id),
      );
      return;
    }
    const { stored: previous } = withdrawalState(scope);
    const next = previous.filter((intent) => intent.id !== id);
    if (next.length === previous.length) return; // A newer tap replaced it.
    if (next.length) storage.setItem(intentKey(scope), JSON.stringify(next));
    else storage.removeItem(intentKey(scope));
  }

  // Settings saves, first use and offline replay share one writer per account, including
  // when a route unmounts before its save finishes.
  const writes = new Map<string, Promise<void>>();
  async function serializeAiConsentWrite(
    scope: string,
    write: () => Promise<void>,
  ) {
    const work = (writes.get(scope) ?? Promise.resolve()).then(write, write);
    writes.set(scope, work);
    try {
      await work;
    } finally {
      if (writes.get(scope) === work) writes.delete(scope);
    }
  }

  function retryable(error: unknown) {
    if (error instanceof ApiError)
      return (
        error.retryable ||
        error.status >= 500 ||
        error.status === 408 ||
        error.status === 429
      );
    return (
      getActionFailureDiagnostics(error, { operation: "ai_consent.sync" })
        .category === "connection"
    );
  }

  /** Durable withdrawals drain independently of the Settings screen. Only live server snapshots
   * are published to the permission query; optimistic choices are display-only. */
  function bindAiConsentSync(cache: ClientReadCache, client: QueryClient) {
    let stopped = false;
    let controller: AbortController | undefined;
    let wakeAgain = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const ready = () =>
      !stopped && onlineManager.isOnline() && focusManager.isFocused();

    function wake() {
      clearTimeout(retryTimer);
      if (!ready()) return;
      const admission = cache.getAdmission();
      const { scope, epoch } = admission;
      if (!scope) return;
      const pending = readAiConsentIntents(scope);
      if (!pending.length) return;
      if (controller) {
        wakeAgain = true;
        return;
      }
      const { signal } = (controller = new AbortController());
      const runtimeCurrent = authService.captureRuntimeGuard();
      const current = () =>
        !stopped &&
        !signal.aborted &&
        runtimeCurrent() &&
        cache.getAdmission() === admission;
      const filter = {
        queryKey: aiPermissionsQueryKey(scope, epoch),
        exact: true,
      };

      void serializeAiConsentWrite(scope, async () => {
        if (!current() || !ready()) return;
        for (const intent of pending) {
          if (!current() || !ready()) return;
          if (!readAiConsentIntents(scope).some(({ id }) => id === intent.id))
            continue;
          const { id, feature, disclosure_version } = intent;
          // Server-side withdrawal deliberately has no disclosure precondition,
          // even when a route is no longer offered. Never replay an enable.
          const snapshot = await aiConsentApi.update(
            scope,
            { feature, enabled: false, disclosure_version },
            signal,
          );
          if (!current()) return;
          await client.cancelQueries(filter);
          if (!current()) return;
          client.setQueryData(filter.queryKey, snapshot);
          acknowledge(scope, id);
        }
      })
        .catch((error: unknown) => {
          // A server outage need not trigger an OS reconnect. Retry slowly, only
          // in the foreground with an admitted account and a pending choice.
          if (current() && ready() && retryable(error))
            retryTimer = setTimeout(wake, 30_000);
        })
        .finally(() => {
          controller = undefined;
          if (wakeAgain) {
            wakeAgain = false;
            wake();
          }
        });
    }

    const unwatch = client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const { scope, epoch } = cache.getAdmission();
      const [name, owner, generation] = event.query.queryKey;
      if (
        scope &&
        name === "ai-permissions" &&
        owner === scope &&
        generation === epoch &&
        event.query.state.data
      ) {
        rememberAiConsentDisplay(
          scope,
          event.query.state.data as AiConsentRead,
        );
      }
    });
    const onScope = cache.subscribe((change) => {
      if (change.kind !== "scope") return;
      controller?.abort();
      wake();
    });
    const onIntent = storage.subscribe((key) => {
      const scope = cache.getAdmission().scope;
      if (scope && key === intentKey(scope)) wake();
    });
    const onTemporary = subscribeTemporary((scope) => {
      if (scope === cache.getAdmission().scope) wake();
    });
    const onOnline = onlineManager.subscribe(wake);
    const onFocus = focusManager.subscribe(wake);
    wake();
    return () => {
      stopped = true;
      controller?.abort();
      clearTimeout(retryTimer);
      unwatch();
      onScope();
      onIntent();
      onTemporary();
      onOnline();
      onFocus();
    };
  }

  return {
    useSeenAiDisclosure,
    useAiConsentIntents,
    readAiConsentIntents,
    withdrawalState,
    rememberAiConsentDisplay,
    withdraw,
    acknowledgeWithdrawal: acknowledge,
    serializeAiConsentWrite,
    bindAiConsentSync,
  };
}
