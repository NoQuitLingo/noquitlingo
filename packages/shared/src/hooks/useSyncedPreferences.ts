import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { preferencesApi as defaultApi } from "@lumoralingo/api";
import type { StorageAdapter } from "../platform/adapter";
import { getPlatformAdapter } from "../platform/adapter";
import {
  normalizeSyncedPreferencePatch,
  type SyncedPreferenceKey,
} from "../preferences/syncedPreferences";
import {
  preferenceJournal,
  type PreferencesApiLike,
  type PreferenceState,
} from "../preferences/preferenceJournal";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";

const LOCAL: PreferenceState = {
  preferences: {},
  revision: 0,
  hydrated: true,
  syncStatus: "local",
  lastError: null,
};
const subscribeNothing = () => () => undefined;
const localSnapshot = () => LOCAL;
export function useSyncedPreferences({
  account,
  storage = getPlatformAdapter()?.storage,
  api = defaultApi,
  debounceMs = 500,
}: {
  account: { backendOrigin: string; userId: string } | null;
  storage?: StorageAdapter;
  api?: PreferencesApiLike;
  debounceMs?: number;
}) {
  const accountKey = account
    ? JSON.stringify([account.backendOrigin, account.userId])
    : "";
  const owner = useMemo(
    () => (account && storage ? preferenceJournal(storage, account) : null),
    [accountKey, storage],
  );
  const saved = useSyncExternalStore(
    owner?.subscribe ?? subscribeNothing,
    owner?.getSnapshot ?? localSnapshot,
    localSnapshot,
  );
  const [local, setLocal] = useState<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const report = useCallback(
    (error: unknown) =>
      reportSharedActionFailure(error, {
        operation: "preferences.sync.save",
        severity: "warning",
      }),
    [],
  );
  const refreshPreferences = useCallback(async () => {
    if (!owner) return;
    try {
      await owner.refresh(api);
    } catch (error) {
      report(error);
    }
  }, [owner, api, report]);
  useEffect(() => {
    owner?.activate();
    void refreshPreferences();
    const online = onlineManager.subscribe((available) => {
      if (available) void refreshPreferences();
    });
    const focused = focusManager.subscribe((visible) => {
      if (visible) void refreshPreferences();
    });
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      online();
      focused();
      owner?.retire();
    };
  }, [owner, refreshPreferences]);
  const updatePreferences = useCallback(
    async (patch: Record<string, unknown>) => {
      const changes = normalizeSyncedPreferencePatch(patch);
      if (!account) {
        setLocal((current) => ({ ...current, ...changes }));
        return;
      }
      if (!owner) throw new Error("preferences_storage_unavailable");
      // Acceptance follows the existing pending-key durable write. Failed storage
      // does not publish a successfully saved preference.
      await owner.update(changes);
      if (timer.current) clearTimeout(timer.current);
      const flush = async () => {
        try {
          await owner.flush(api);
        } catch (error) {
          report(error);
        }
      };
      if (debounceMs <= 0) await flush();
      else
        timer.current = setTimeout(() => {
          void flush();
        }, debounceMs);
    },
    [accountKey, owner, api, debounceMs, report],
  );
  const updatePreference = useCallback(
    (key: SyncedPreferenceKey, value: unknown) =>
      updatePreferences({ [key]: value }),
    [updatePreferences],
  );
  return {
    data: owner
      ? saved
      : { ...LOCAL, preferences: local, configuredKeys: Object.keys(local) },
    actions: { updatePreference, updatePreferences, refreshPreferences },
  };
}
