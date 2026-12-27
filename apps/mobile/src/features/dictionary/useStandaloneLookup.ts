import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import {
  authService,
  dictionaryApi,
  runWithRequestDeadline,
} from "@noquitlingo/api";
import { useAuthStore, useSettingsStore } from "@noquitlingo/store";
import { onlineManager } from "@tanstack/react-query";
import {
  createStandaloneLookupSession,
  observeDictionaryLookup,
  observeStandaloneDictionaryLookup,
  type DictionaryReader,
  type StandaloneLookupAccess,
} from "@noquitlingo/shared";
import { createLinkedDictionaryReader } from "@noquitlingo/shared/local-dictionaries/reader";
import {
  isLocalDictionaryAvailable,
  localDictionaryPort,
} from "../../../modules/local-dictionaries";
import { streamStandaloneExplanation } from "./streamStandaloneExplanation";
import { useEventCallback } from "../../hooks/useEventCallback";
import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";

// sourceIds: [] alone is not a privacy boundary: an ordinary reader still asks
// for its source catalog. Guests receive a transport with no network capability.
const localOnlyRemote: DictionaryReader = {
  sources: async () => ({
    data: { items: [], runtime: { state: "unconfigured" } },
  }),
  lookup: async (word) => ({ data: { word, found: false, results: [] } }),
};
function access(): StandaloneLookupAccess {
  const auth = useAuthStore.getState();
  if (!auth.isInitialized || !auth.remoteAdmission?.()) return "guest";
  return onlineManager.isOnline() ? "online" : "offline";
}
function captureRemoteGuard(sourceCurrent: () => boolean) {
  const runtime = authService.captureRuntimeGuard();
  const admission = useAuthStore.getState().remoteAdmission;
  return () => sourceCurrent() && runtime() && Boolean(admission?.());
}

export function createMobileStandaloneLookup(
  sourceCurrent = () => true,
  canExplain = () => false,
) {
  const beganDuringBootstrap = !useAuthStore.getState().isInitialized;
  let initialLocalGuard: (() => boolean) | undefined;
  const captureAuthLocalGuard = () => {
    if (!beganDuringBootstrap || initialLocalGuard)
      return authService.captureLocalAdmissionGuard();
    // Before the first identity resolves, only account-independent device data
    // is admitted. Initial hydration is not an account switch. Freeze the
    // existing auth fence at first admission; subsequent retirements clear it.
    return () => {
      if (!useAuthStore.getState().isInitialized) return true;
      initialLocalGuard ??= authService.captureLocalAdmissionGuard();
      return initialLocalGuard();
    };
  };
  const sessionAccess = (): StandaloneLookupAccess =>
    sourceCurrent() ? access() : "guest";
  return createStandaloneLookupSession({
    access: sessionAccess,
    canExplain,
    learningLanguage: () => useSettingsStore.getState().learningLanguage,
    explanationLocale: () =>
      useSettingsStore.getState().explanationLocale ?? "en-US",
    captureLocalGuard: () => {
      const current = captureAuthLocalGuard();
      return () => sourceCurrent() && current();
    },
    captureRemoteGuard: () => captureRemoteGuard(sourceCurrent),
    explain: (payload, signal, onChunk) => {
      const current = captureRemoteGuard(sourceCurrent);
      return streamStandaloneExplanation(
        payload,
        signal,
        () => current() && canExplain() && sessionAccess() === "online",
        onChunk,
      );
    },
    observeDictionary: ({
      text,
      learningLanguage,
      remote: requestedRemote,
      onChange,
      onRetired,
    }) => {
      const current = captureRemoteGuard(sourceCurrent);
      const canReadRemote = () => current() && sessionAccess() === "online";
      const online = requestedRemote && canReadRemote();
      const scope = authService.getSessionScope();
      const readRemote = <T>(
        signal: AbortSignal,
        read: (signal: AbortSignal) => Promise<T>,
      ) =>
        runWithRequestDeadline(
          async (requestSignal) => {
            if (!canReadRemote()) throw new Error("Lookup admission retired");
            const data = await read(requestSignal);
            if (!current()) throw new Error("Lookup admission retired");
            return { data };
          },
          15_000,
          signal,
        );
      const remote: DictionaryReader = online
        ? {
            observe: observeStandaloneDictionaryLookup,
            getScope: () => (current() ? scope : null),
            subscribe: (listener) =>
              useAuthStore.subscribe(() => {
                if (!current()) listener("scope");
              }),
            sources: ({ signal }) =>
              readRemote(signal, (requestSignal) =>
                dictionaryApi.listSources({
                  learningLanguage,
                  signal: requestSignal,
                  cache: "no-store",
                  isCurrent: canReadRemote,
                }),
              ),
            lookup: (word, ids, { signal }) =>
              readRemote(signal, async (requestSignal) => {
                // The progressive observer requests one source per job. Unlike
                // the legacy aggregate endpoint, an unavailable source rejects
                // instead of being silently represented as a completed miss.
                const results = await Promise.all(
                  ids.map((id) =>
                    dictionaryApi.lookupSource(id, word, {
                      learningLanguage,
                      signal: requestSignal,
                      cache: "no-store",
                      isCurrent: canReadRemote,
                    }),
                  ),
                );
                return { word, found: results.some((r) => r.found), results };
              }),
          }
        : localOnlyRemote;
      const reader = isLocalDictionaryAvailable()
        ? createLinkedDictionaryReader(localDictionaryPort, remote)
        : remote;
      const settings = useSettingsStore.getState();
      return observeDictionaryLookup({
        reader,
        word: text,
        learningLanguage,
        exactQuery: true,
        refreshOnLifecycle: false,
        sourceIds: !online
          ? []
          : learningLanguage === "en" &&
              settings.enabledDictionarySourceSelectionExplicit
            ? settings.enabledDictionarySourceIds
            : undefined,
        explanationLocale: settings.explanationLocale ?? "en-US",
        onChange,
        onScopeRetired: onRetired,
      });
    },
  });
}

export function useStandaloneLookup(sourceCurrent?: () => boolean) {
  const { allowed, canUse } = useAiFeaturePermission("phrase");
  const canExplain = useEventCallback(canUse);
  // A route is keyed by external request ID; its source guard never migrates
  // onto another selection even while native retirement precedes JS events.
  const [session] = useState(() =>
    createMobileStandaloneLookup(sourceCurrent, canExplain),
  );
  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  useEffect(() => {
    const auth = useAuthStore.subscribe(() => session.accessChanged());
    const online = onlineManager.subscribe(() => session.accessChanged());
    const app = AppState.addEventListener("change", (next) => {
      // iOS permission sheets briefly make the app inactive. Retiring the
      // search then would also cancel dictation before permission completes.
      if (next === "background") session.reset();
    });
    session.accessChanged();
    return () => {
      auth();
      online();
      app.remove();
      session.dispose();
    };
  }, [session]);
  useEffect(() => session.accessChanged(), [allowed, session]);
  return { state, session };
}
