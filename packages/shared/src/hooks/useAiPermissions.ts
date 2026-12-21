import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  onlineManager,
  useQuery,
  useQueryClient,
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
import type { AiConsentStore } from "./aiConsentStore";
import { useCacheAdmission } from "./useCacheAdmission";

type PermissionCache = Parameters<typeof useCacheAdmission>[0];
export type AiPermissionUse = AiConsentFeature | "podcast_alignment";

function allowsUse(snapshot: AiConsentRead | undefined, use: AiPermissionUse) {
  const feature = use === "podcast_alignment" ? "live_cc" : use;
  return (
    snapshot?.choices.some(
      (choice) =>
        choice.feature === feature &&
        choice.enabled === true &&
        (use !== "podcast_alignment" ||
          (Boolean(choice.alignment_recipients?.length) &&
            choice.alignment_enabled === true)),
    ) ?? false
  );
}

export const aiPermissionsQueryKey = (scope: string | null, epoch: number) =>
  ["ai-permissions", scope, epoch] as const;

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const isOnline = () => onlineManager.isOnline();

export function useAiServiceOnline() {
  return useSyncExternalStore(subscribeOnline, isOnline, isOnline);
}

// Memory only. An old account/backend runtime (including A → B → A) cannot
// offer a permission while the current account's choices are still loading.
export function useAiPermissions(
  cache: PermissionCache,
  active = true,
  queryClient?: QueryClient,
) {
  const { scope, epoch } = useCacheAdmission(cache);
  const client = useQueryClient(queryClient);
  const queryKey = useMemo(
    () => aiPermissionsQueryKey(scope, epoch),
    [scope, epoch],
  );
  const read = useCallback(
    ({ signal }: { signal: AbortSignal }) => aiConsentApi.read(scope!, signal),
    [scope],
  );
  const refresh = useCallback(async () => {
    if (!active || !scope || !isOnline()) return;
    await client.fetchQuery({
      queryKey,
      queryFn: read,
      staleTime: 0,
      retry: false,
      networkMode: "always",
    });
    return client.getQueryData<AiConsentRead>(queryKey);
  }, [active, scope, client, queryKey, read]);
  const query = useQuery(
    {
      queryKey,
      queryFn: read,
      enabled: active && !!scope,
      staleTime: 30_000,
      retry: false,
      refetchOnWindowFocus: "always",
      refetchOnReconnect: "always",
    },
    client,
  );
  const isCurrent = useCallback(() => {
    const admission = cache.getAdmission();
    return Boolean(
      scope && admission.scope === scope && admission.epoch === epoch,
    );
  }, [cache, scope, epoch]);

  const canUse = useCallback(
    (feature: AiPermissionUse) => {
      if (!active || !isCurrent() || !onlineManager.isOnline()) return false;
      const state = client.getQueryState<AiConsentRead>(queryKey);
      return state?.status === "success" && allowsUse(state.data, feature);
    },
    [active, client, isCurrent, queryKey],
  );

  return { scope, query, queryKey, client, isCurrent, canUse, refresh };
}

export type AiConsentPrompt = {
  kind: "allow" | "settings" | "withdrawn" | "retry";
  choice: AiConsentChoice;
  signal: AbortSignal;
};
export type AiConsentNotice =
  | "checking"
  | "offline"
  | "withdrawnOffline"
  | "loadFailed"
  | "featureUnavailable"
  | "disclosureChanged"
  | "saveFailed";
export type AiConsentPolicy = {
  store: AiConsentStore;
  prompt: (prompt: AiConsentPrompt) => Promise<boolean>;
  notify: (notice: AiConsentNotice) => void;
};

type Session = ReturnType<typeof useAiPermissions>;
function pendingWithdrawal(
  store: AiConsentStore,
  scope: string,
  feature: AiConsentFeature,
) {
  const { readable, pending } = store.withdrawalState(scope);
  return { readable, veto: pending.find((row) => row.feature === feature) };
}

// An explicit action may ask. Automatic generation, replay, shake and transport
// checks may only inspect or refresh a grant; they never invoke the presenter.
const deciding = new WeakSet<QueryClient>();
function useDecision(
  session: Session,
  policy: AiConsentPolicy,
  active: boolean,
) {
  const { client, scope, queryKey, isCurrent, refresh } = session;
  const { store, prompt, notify: sendNotice } = policy;
  const owner = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    if (active) owner.current = controller;
    return () => {
      controller.abort();
      owner.current = null;
    };
  }, [active, scope, queryKey]);
  return useCallback(
    async (
      use: AiPermissionUse,
      settings?: {
        choice: AiConsentChoice;
        enabled: boolean;
        confirmEnable: boolean;
      },
    ) => {
      const signal = owner.current?.signal;
      if (!scope || !isCurrent() || !signal || signal.aborted) return false;
      const runtime = authService.captureRuntimeGuard();
      const current = () => !signal.aborted && runtime() && isCurrent();
      if (settings?.enabled === false) {
        // The local veto is synchronous. Only the app-level binding sends it,
        // so retiring this screen does not cancel a pending withdrawal.
        const saved = await store
          .withdraw(scope, settings.choice)
          .catch(() => false);
        if (!current()) return false;
        if (!saved) sendNotice("saveFailed");
        else if (!isOnline()) sendNotice("withdrawnOffline");
        return saved;
      }
      if (deciding.has(client)) return false;
      const feature = use === "podcast_alignment" ? "live_cc" : use;
      const revoked = () => pendingWithdrawal(store, scope, feature);
      // A Settings enable can supersede a pending withdrawal, but never a
      // newer veto made while the confirmation or write was outstanding.
      const previous = settings ? revoked() : undefined;
      const superseded = previous?.veto?.id;
      const filter = { queryKey, exact: true };
      deciding.add(client);
      try {
        if (!isOnline()) {
          sendNotice("offline");
          return false;
        }
        if (previous && !previous.readable) {
          sendNotice("loadFailed");
          return false;
        }
        let choice = settings?.choice;
        if (!choice) {
          const waiting = setTimeout(() => {
            if (current()) sendNotice("checking");
          }, 600);
          let snapshot;
          try {
            snapshot = await refresh();
          } finally {
            clearTimeout(waiting);
          }
          if (!current() || !isOnline()) return false;
          choice = snapshot?.choices.find((row) => row.feature === feature);
          if (
            !choice ||
            (use === "podcast_alignment" &&
              !choice.alignment_recipients?.length)
          ) {
            sendNotice("featureUnavailable");
            return false;
          }
          const { readable, veto } = revoked();
          if (!readable) {
            sendNotice("loadFailed");
            return false;
          }
          if (veto || choice.attention === "withdrawn") {
            await prompt({ kind: "withdrawn", choice, signal });
            return false;
          }
          if (allowsUse(snapshot, use)) return true;
        }
        const reviewed = choice;
        if (!settings || settings.confirmEnable) {
          if (
            !(await prompt({
              kind: settings ? "settings" : "allow",
              choice: reviewed,
              signal,
            }))
          )
            return false;
        }
        while (current()) {
          if (!isOnline()) {
            sendNotice("offline");
            return false;
          }
          let saved = false;
          try {
            await store.serializeAiConsentWrite(scope, async () => {
              const { readable, veto } = revoked();
              if (!current() || !readable || (veto && veto.id !== superseded))
                return;
              const latest = client
                .getQueryData<AiConsentRead>(queryKey)
                ?.choices.find((c) => c.feature === feature);
              if (
                latest?.disclosure_version !== reviewed.disclosure_version ||
                (!settings && latest.attention === "withdrawn")
              ) {
                sendNotice("disclosureChanged");
                return;
              }
              const snapshot = await aiConsentApi.update(scope, {
                feature,
                enabled: true,
                disclosure_version: reviewed.disclosure_version,
              });
              if (!isCurrent() || !runtime()) return;
              await client.cancelQueries(filter);
              if (!isCurrent() || !runtime()) return;
              client.setQueryData(queryKey, snapshot);
              store.rememberAiConsentDisplay(scope, snapshot);
              if (superseded) store.acknowledgeWithdrawal(scope, superseded);
              const after = revoked();
              saved = after.readable && !after.veto && allowsUse(snapshot, use);
            });
            return current() && saved;
          } catch (error) {
            if (!current()) return false;
            if (
              error instanceof ApiError &&
              error.code === "ai.consent.disclosure.changed"
            ) {
              sendNotice("disclosureChanged");
              void client.resetQueries(filter);
              return false;
            }
            if (settings) {
              sendNotice("saveFailed");
              void client.resetQueries(filter);
              return false;
            }
            if (!(await prompt({ kind: "retry", choice: reviewed, signal })))
              return false;
          }
        }
      } catch {
        if (current()) sendNotice(settings ? "saveFailed" : "loadFailed");
      } finally {
        deciding.delete(client);
      }
      return false;
    },
    [client, scope, isCurrent, queryKey, refresh, prompt, sendNotice, store],
  );
}

export function needsAlignmentReview(choice: AiConsentChoice) {
  return (
    choice.feature === "live_cc" &&
    choice.enabled &&
    choice.alignment_enabled === false &&
    !!choice.alignment_recipients?.length
  );
}

export function useAiConsentEditor(
  session: Session,
  policy: AiConsentPolicy,
  confirmEnable: boolean,
) {
  const { scope, query } = session;
  const { store } = policy;
  const decide = useDecision(session, policy, true);
  const [pendingFeature, pending] = useState<AiConsentFeature | null>(null);
  const { pending: intents } = store.useAiConsentIntents(scope);
  const seen = store.useSeenAiDisclosure(scope);
  const online = useAiServiceOnline();
  const basis =
    query.data?.choices ??
    ((!online || query.isError) && seen.length ? seen : null);
  const data = basis
    ? {
        choices: basis.map((choice) =>
          intents.some((row) => row.feature === choice.feature && !row.enabled)
            ? {
                ...choice,
                enabled: false,
                alignment_enabled: false,
                attention: "withdrawn" as const,
              }
            : choice,
        ),
      }
    : null;
  const saving = useRef(false);
  async function save(choice: AiConsentChoice, enabled: boolean) {
    if (
      saving.current ||
      (choice.enabled === enabled && !(enabled && needsAlignmentReview(choice)))
    )
      return false;
    saving.current = true;
    pending(choice.feature);
    try {
      return await decide(choice.feature, { choice, enabled, confirmEnable });
    } finally {
      saving.current = false;
      pending(null);
    }
  }
  return {
    scope,
    query,
    data,
    pending: pendingFeature !== null,
    pendingFeature,
    save,
  };
}

export type AiFeaturePermission = {
  allowed: boolean;
  canUse: () => boolean;
  confirm: () => Promise<boolean>;
  request: () => Promise<boolean>;
};

export function useAiFeaturePermission(
  cache: PermissionCache,
  feature: AiPermissionUse,
  active: boolean,
  policy: AiConsentPolicy,
  queryClient?: QueryClient,
): AiFeaturePermission {
  const session = useAiPermissions(cache, active, queryClient);
  const { scope, canUse, refresh, query } = session;
  const online = useAiServiceOnline();
  const { store } = policy;
  const { readable, pending } = store.useAiConsentIntents(scope);
  const id = feature === "podcast_alignment" ? "live_cc" : feature;
  const check = useCallback(() => {
    if (!canUse(feature) || !scope) return false;
    const state = pendingWithdrawal(store, scope, id);
    return state.readable && !state.veto;
  }, [canUse, feature, scope, store, id]);
  const confirm = useCallback(async () => {
    if (!check()) return false;
    try {
      await refresh();
      return check();
    } catch {
      return false;
    }
  }, [check, refresh]);
  const decide = useDecision(session, policy, active);
  const request = useCallback(
    async () => (await decide(feature)) && check(),
    [decide, feature, check],
  );
  return {
    allowed:
      online &&
      active &&
      query.isSuccess &&
      readable &&
      allowsUse(query.data, feature) &&
      !pending.some((row) => row.feature === id && !row.enabled),
    canUse: check,
    confirm,
    request,
  };
}
