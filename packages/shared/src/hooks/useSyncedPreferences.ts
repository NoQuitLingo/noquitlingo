import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  SyncedPreferencesPatch,
  SyncedPreferencesSnapshot,
} from "@lumoralingo/api";
import { preferencesApi as defaultApi } from "@lumoralingo/api";

import type { StorageAdapter } from "../platform/adapter";
import { getPlatformAdapter } from "../platform/adapter";
import {
  buildSyncedPreferencesStorageKey,
  normalizeSyncedPreferencePatch,
  type SyncedPreferenceKey,
} from "../preferences/syncedPreferences";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";

type AccountScope = { backendOrigin: string; userId: string } | null;
type SyncStatus =
  "local" | "applying" | "synced" | "saving" | "offline-pending" | "error";

type PreferencesApiLike = {
  getPreferences: () => Promise<SyncedPreferencesSnapshot>;
  patchPreferences: (
    payload: SyncedPreferencesPatch,
  ) => Promise<SyncedPreferencesSnapshot>;
};

type SyncedPreferencesOptions = {
  account: AccountScope;
  storage?: StorageAdapter;
  api?: PreferencesApiLike;
  debounceMs?: number;
};

function readSnapshot(raw: string | null): SyncedPreferencesSnapshot | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as SyncedPreferencesSnapshot;
  } catch {
    return null;
  }
}

function readPendingChanges(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function useSyncedPreferences({
  account,
  storage = getPlatformAdapter()?.storage,
  api = defaultApi,
  debounceMs = 500,
}: SyncedPreferencesOptions) {
  const [preferences, setPreferences] = useState<Record<string, unknown>>({});
  const [revision, setRevision] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(
    account ? "applying" : "local",
  );
  const [lastError, setLastError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revisionRef = useRef(0);
  const hasAccount = Boolean(account);
  const accountScopeKey = account
    ? `${account.backendOrigin}\u0000${account.userId}`
    : "";

  const keys = useMemo(() => {
    if (!account) {
      return null;
    }
    return {
      cache: buildSyncedPreferencesStorageKey(account),
      pending: buildSyncedPreferencesStorageKey({ ...account, pending: true }),
    };
  }, [accountScopeKey]);

  const applySnapshot = useCallback((snapshot: SyncedPreferencesSnapshot) => {
    setPreferences((snapshot.preferences || {}) as Record<string, unknown>);
    const nextRevision = snapshot.revision || 0;
    revisionRef.current = nextRevision;
    setRevision(nextRevision);
  }, []);

  const writeSnapshot = useCallback(
    async (snapshot: SyncedPreferencesSnapshot) => {
      applySnapshot(snapshot);
      if (storage && keys) {
        await storage.setItem(keys.cache, JSON.stringify(snapshot));
      }
    },
    [applySnapshot, keys, storage],
  );

  const flush = useCallback(async () => {
    if (!storage || !keys || !hasAccount) {
      return;
    }
    setSyncStatus("saving");
    try {
      const raw = await storage.getItem(keys.pending);
      const changes = normalizeSyncedPreferencePatch(readPendingChanges(raw));
      if (Object.keys(changes).length === 0) {
        setSyncStatus("synced");
        setLastError(null);
        return;
      }

      const snapshot = await api.patchPreferences({
        base_revision: revisionRef.current,
        changes,
      });
      await storage.removeItem(keys.pending);
      await writeSnapshot(snapshot);
      setSyncStatus("synced");
      setLastError(null);
    } catch (error) {
      reportSharedActionFailure(error, {
        operation: "preferences.sync.save",
        severity: "warning",
      });
      setSyncStatus("offline-pending");
      setLastError(
        "We couldn't sync your settings. Your changes remain saved on this device.",
      );
    }
  }, [api, hasAccount, keys, storage, writeSnapshot]);

  const refreshPreferences = useCallback(async () => {
    if (!hasAccount || !storage || !keys) {
      setSyncStatus("local");
      return;
    }

    setSyncStatus("applying");
    let cached: SyncedPreferencesSnapshot | null = null;

    try {
      cached = readSnapshot(await storage.getItem(keys.cache));
      if (cached) {
        applySnapshot(cached);
      }
      const snapshot = await api.getPreferences();
      await writeSnapshot(snapshot);
      await flush();
      setSyncStatus("synced");
      setLastError(null);
    } catch (error) {
      reportSharedActionFailure(error, {
        operation: "preferences.sync.load",
        severity: "warning",
      });
      setSyncStatus(cached ? "offline-pending" : "error");
      setLastError(
        cached
          ? "We couldn't sync your settings. Using the copy saved on this device."
          : "We couldn't load your saved settings. Try again.",
      );
    }
  }, [api, applySnapshot, flush, hasAccount, keys, storage, writeSnapshot]);

  useEffect(() => {
    void refreshPreferences();
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, [refreshPreferences]);

  const updatePreferences = useCallback(
    async (patch: Record<string, unknown>) => {
      const changes = normalizeSyncedPreferencePatch(patch);
      setPreferences((current) => ({ ...current, ...changes }));

      if (!storage || !keys || !hasAccount) {
        setSyncStatus("local");
        return;
      }

      try {
        const pendingRaw = await storage.getItem(keys.pending);
        const pending = readPendingChanges(pendingRaw);
        await storage.setItem(
          keys.pending,
          JSON.stringify({ ...pending, ...changes }),
        );

        if (timerRef.current) {
          clearTimeout(timerRef.current);
        }
        if (debounceMs <= 0) {
          await flush();
          return;
        }
        timerRef.current = setTimeout(() => {
          void flush();
        }, debounceMs);
      } catch (error) {
        reportSharedActionFailure(error, {
          operation: "preferences.device.save",
        });
        setSyncStatus("error");
        setLastError(
          "We couldn't save this setting on this device. Try again.",
        );
        throw error;
      }
    },
    [debounceMs, flush, hasAccount, keys, storage],
  );

  const updatePreference = useCallback(
    (key: SyncedPreferenceKey, value: unknown) =>
      updatePreferences({ [key]: value }),
    [updatePreferences],
  );

  return {
    data: {
      preferences,
      revision,
      hydrated: syncStatus !== "applying",
      syncStatus,
      lastError,
    },
    actions: {
      updatePreference,
      updatePreferences,
      refreshPreferences,
    },
  };
}
