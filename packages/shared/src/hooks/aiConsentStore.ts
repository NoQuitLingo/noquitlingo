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
  function useLocalList<T>(key: string | null) {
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
    const read = useCallback(() => (key ? storage.getItem(key) : null), [key]);
    const raw = useSyncExternalStore(subscribe, read, read);
    return useMemo(() => parseList<T>(raw), [raw]);
  }

  function useSeenAiDisclosure(scope: string | null) {
    return useLocalList<AiConsentChoice>(scope ? displayKey(scope) : null);
  }

  function useAiConsentIntents(scope: string | null) {
    const rows = useLocalList<Intent>(scope ? intentKey(scope) : null);
    return rows.filter((row) => row.enabled === false);
  }

  function readAiConsentIntents(scope: string) {
    // Older onboarding builds also stored opt-ins. Never send a legacy
    // queued approval without a fresh explicit action.
    return parseList<Intent>(storage.getItem(intentKey(scope))).filter(
      (row) => row.enabled === false,
    );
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

  function withdraw(scope: string, choice: AiConsentChoice) {
    const remaining = readAiConsentIntents(scope).filter(
      (intent) => intent.feature !== choice.feature,
    );
    const intent: Intent = {
      id: storage.randomUUID(),
      feature: choice.feature,
      enabled: false,
      disclosure_version: choice.disclosure_version,
    };
    storage.setItem(intentKey(scope), JSON.stringify([...remaining, intent]));
  }

  function acknowledge(scope: string, id: string) {
    const previous = readAiConsentIntents(scope);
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
      onOnline();
      onFocus();
    };
  }

  return {
    useSeenAiDisclosure,
    useAiConsentIntents,
    readAiConsentIntents,
    rememberAiConsentDisplay,
    withdraw,
    acknowledgeWithdrawal: acknowledge,
    serializeAiConsentWrite,
    bindAiConsentSync,
  };
}
