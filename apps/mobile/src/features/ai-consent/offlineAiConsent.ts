import { useCallback, useMemo, useSyncExternalStore } from "react";
import { randomUUID } from "expo-crypto";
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
import {
  aiPermissionsQueryKey,
  getActionFailureDiagnostics,
} from "@lumoralingo/shared";
import type { ClientReadCache } from "@lumoralingo/shared/client-cache";
import { mobileMMKV, mobileStorage } from "../../lib/mmkvStorage";

type Intent = {
  id: string;
  feature: AiConsentFeature;
  enabled: boolean;
  disclosure_version: string;
};

const displayKey = (scope: string) =>
  `ai-consent-display:v1::${encodeURIComponent(scope)}`;
const intentKey = (scope: string) =>
  `ai-consent-pending:v1::${encodeURIComponent(scope)}`;

function parseList<T>(raw: string | null): T[] {
  try {
    const value: unknown = raw && JSON.parse(raw);
    if (Array.isArray(value)) return value;
  } catch {
    // No usable local record.
  }
  return [];
}

function useLocalList<T>(key: string | null) {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!key) return () => {};
      const subscription = mobileMMKV.addOnValueChangedListener((changed) => {
        if (changed === key) listener();
      });
      return () => subscription.remove();
    },
    [key],
  );
  const read = useCallback(
    () => (key ? mobileStorage.getItem(key) : null),
    [key],
  );
  const raw = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => parseList<T>(raw), [raw]);
}

export function useSeenAiDisclosure(scope: string | null) {
  return useLocalList<AiConsentChoice>(scope ? displayKey(scope) : null);
}

export function useAiConsentIntents(scope: string | null) {
  return useLocalList<Intent>(scope ? intentKey(scope) : null);
}

export function readAiConsentIntents(scope: string) {
  return parseList<Intent>(mobileStorage.getItem(intentKey(scope)));
}

// Keep only the fields needed to render the previously seen switch and terms.
// This display record must never populate the live permission query.
export function rememberAiConsentDisplay(
  scope: string,
  snapshot: AiConsentRead,
) {
  const key = displayKey(scope);
  const raw = JSON.stringify(
    snapshot.choices.map(
      ({
        feature,
        recipients,
        alignment_recipients,
        disclosure_version,
        enabled,
      }) => ({
        feature,
        recipients,
        alignment_recipients,
        disclosure_version,
        enabled,
      }),
    ),
  );
  if (mobileStorage.getItem(key) !== raw) mobileStorage.setItem(key, raw);
}

export function stageAiConsentIntent(
  scope: string,
  choice: AiConsentChoice,
  enabled: boolean,
) {
  const remaining = readAiConsentIntents(scope).filter(
    (intent) => intent.feature !== choice.feature,
  );
  const intent: Intent = {
    id: randomUUID(),
    feature: choice.feature,
    enabled,
    disclosure_version: choice.disclosure_version,
  };
  mobileStorage.setItem(
    intentKey(scope),
    JSON.stringify([...remaining, intent]),
  );
}

export function clearAiConsentIntent(scope: string, feature: AiConsentFeature) {
  const intent = readAiConsentIntents(scope).find(
    (row) => row.feature === feature,
  );
  if (intent) acknowledge(scope, intent.id);
}

function acknowledge(scope: string, id: string) {
  const previous = readAiConsentIntents(scope);
  const next = previous.filter((intent) => intent.id !== id);
  if (next.length === previous.length) return; // A newer tap replaced it.
  if (next.length)
    mobileStorage.setItem(intentKey(scope), JSON.stringify(next));
  else mobileStorage.removeItem(intentKey(scope));
}

// Settings saves and onboarding replay share one writer per account, including
// when a route unmounts before its save finishes.
const writes = new Map<string, Promise<void>>();
export async function serializeAiConsentWrite(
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

/** Durable intent drains independently of Step 3. Only live server snapshots
 * are published to the permission query; optimistic choices are display-only. */
export function bindAiConsentSync(cache: ClientReadCache, client: QueryClient) {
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
      let snapshot = await aiConsentApi.read(scope, signal);
      for (const intent of pending) {
        if (!current() || !ready()) return;
        if (!readAiConsentIntents(scope).some(({ id }) => id === intent.id))
          continue;
        const { id, ...payload } = intent;
        const saved = snapshot.choices.find(
          ({ feature }) => feature === intent.feature,
        );
        const stillDisclosed =
          saved?.disclosure_version === intent.disclosure_version;
        if (
          (!intent.enabled || stillDisclosed) &&
          saved?.enabled !== intent.enabled
        ) {
          try {
            snapshot = await aiConsentApi.update(scope, payload, signal);
          } catch (error) {
            if (!current()) return;
            // Only an explicit server refusal retires the decision. An
            // interrupted or unreadable reply can follow a successful save.
            if (!(error instanceof ApiError) || retryable(error)) throw error;
            acknowledge(scope, id);
            // A rejection may mean the terms changed between GET and PATCH.
            snapshot = await aiConsentApi.read(scope, signal);
          }
        }
        if (!current()) return;
        await client.cancelQueries(filter);
        if (!current()) return;
        client.setQueryData(filter.queryKey, snapshot);
        rememberAiConsentDisplay(scope, snapshot);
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

  const onScope = cache.subscribe((change) => {
    if (change.kind !== "scope") return;
    controller?.abort();
    wake();
  });
  const onIntent = mobileMMKV.addOnValueChangedListener((key) => {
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
    onScope();
    onIntent.remove();
    onOnline();
    onFocus();
  };
}
