/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useContext,
  useCallback,
  useState,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ReactNode } from "react";
import type { LiveAssistantModelId } from "@noquitlingo/api";
import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  normalizeUiLocalePreference,
  resolveInitialExplanationLocale,
  type UiLocalePreference,
} from "@noquitlingo/i18n";
import {
  DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
  DEFAULT_THEME_PREFERENCE,
  SYNCED_PREFERENCE_KEYS,
  isExplanationLocale,
  isLookupPronunciationSource,
  isLookupPronunciationServerProvider,
  type LookupPronunciationSource,
  type LookupPronunciationServerProvider,
  normalizeContextualLookupMaxTurns,
  normalizeExplanationLocale,
  normalizeThemePreference,
  useSyncedPreferences,
  type ExplanationLocale,
  type ThemePreference,
} from "@noquitlingo/shared";
import { ToastProvider } from "../components/ui/Toast";
import { useDeferDesktopUpdate } from "./desktopUpdates";
import {
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
  patchDesktopSettingsSnapshot,
  type DesktopSettingsSnapshot,
} from "../utils/desktopBridge";
import { getActiveWordbookEntries } from "../api/userSettings";
import {
  initializeAuthBaseUrlFromSettings,
  subscribeAccessToken,
  subscribeAuthSessionScope,
} from "../api/auth";
import { getActiveAccountProfile } from "../auth/accountProfiles";
import { reportWebActionFailure } from "../utils/actionFailureReporting";
import { WEB_SETTINGS_STORAGE_KEY, WebThemeProvider } from "../theme";
import {
  DEFAULT_NANO_VOICE,
  isNanoVoice,
  type NanoVoiceId,
} from "@noquitlingo/shared/speech/nano/catalog";
import {
  readWebPreferredLanguages,
  resolveWebUiLocale,
  synchronizeWebUiLocale,
} from "../i18n/webI18n";

export interface GlobalSettings {
  betaFeaturesEnabled: boolean;
  showLiveAssistantShortcut: boolean;
  liveAssistantModel: LiveAssistantModelId | null | undefined;
  theme: ThemePreference;
  uiLocalePreference: UiLocalePreference;
  autoPronounce: boolean;
  lookupPronunciationSource: LookupPronunciationSource;
  lookupPronunciationServerProvider: LookupPronunciationServerProvider;
  lookupPronunciationClientVoice: NanoVoiceId;
  markerModePrefetchExplanation: boolean;
  readingWordWiseEnabled: boolean;
  readingWordWiseIncludeUnhighlightedCollocations: boolean;
  activeWordbookWords: string[];
  activeWordbookPhrases: string[];
  podcastSpeed: number;
  podcastProxyPlaybackEnabled: boolean;
  podcastWordFocusEnabled: boolean;
  podcastKeymapMode: "standard" | "vim";
  focusListeningQuickMarkEnabled: boolean;
  unclearMarkAutoReplayCount: number;
  unclearMarkRevealContextOnFinalReplay: boolean;
  focusListeningTranscriptRevealOnDemand: boolean;
  collocationDisplayLevel: "basic" | "core" | "full";
  backendOverrideEnabled: boolean;
  backendBaseUrl: string;
  desktopRuntimeMode: "unset" | "cloud" | "local-only" | "self-hosted";
  cloudSyncEnabled: boolean;
  localMergeRequired: boolean;
  transcriptionRemoteUrl: string;
  enabledDictionarySourceIds: string[];
  enabledDictionarySourceSelectionExplicit?: boolean;
  contextualLookupMaxTurns: number;
  learningLanguage: string;
  explanationLocale: ExplanationLocale;
  desktopContentDownloadDir?: string;
}

interface GlobalContextValue {
  state: {
    settings: GlobalSettings;
    preferencesHydrated?: boolean;
  };
  actions: {
    updateSetting: <K extends keyof GlobalSettings>(
      key: K,
      value: GlobalSettings[K],
    ) => void;
  };
}

const GlobalContext = createContext<GlobalContextValue | null>(null);

export const DEFAULT_SETTINGS = {
  betaFeaturesEnabled: false,
  showLiveAssistantShortcut: true,
  liveAssistantModel: undefined,
  theme: DEFAULT_THEME_PREFERENCE,
  uiLocalePreference: DEFAULT_UI_LOCALE_PREFERENCE,
  autoPronounce: true,
  lookupPronunciationSource: "client" as const,
  lookupPronunciationServerProvider: "default" as const,
  lookupPronunciationClientVoice: DEFAULT_NANO_VOICE,
  markerModePrefetchExplanation: true,
  readingWordWiseEnabled: false,
  readingWordWiseIncludeUnhighlightedCollocations: false,
  activeWordbookWords: [] as string[],
  activeWordbookPhrases: [] as string[],
  podcastSpeed: 1.0,
  podcastProxyPlaybackEnabled: false,
  podcastWordFocusEnabled: false,
  podcastKeymapMode: "vim" as const,
  focusListeningQuickMarkEnabled: true,
  unclearMarkAutoReplayCount: 2,
  unclearMarkRevealContextOnFinalReplay: true,
  focusListeningTranscriptRevealOnDemand: true,
  collocationDisplayLevel: "core" as const,
  backendOverrideEnabled: false,
  backendBaseUrl: "",
  desktopRuntimeMode: "unset" as const,
  cloudSyncEnabled: false,
  localMergeRequired: false,
  transcriptionRemoteUrl: "",
  enabledDictionarySourceIds: [] as string[],
  enabledDictionarySourceSelectionExplicit: false,
  contextualLookupMaxTurns: DEFAULT_CONTEXTUAL_LOOKUP_MAX_TURNS,
  learningLanguage: "en",
  explanationLocale: resolveInitialExplanationLocale(
    readWebPreferredLanguages(),
  ),
  desktopContentDownloadDir: "",
};

interface CachedWordbookSnapshot {
  etag: string | null;
  words: string[];
  phrases: string[];
}

const activeWordbookCacheKey = (
  account = getActiveAccountProfile(),
): string | null => {
  if (!account) return null;
  return `shared-wordbooks-active-v2:${encodeURIComponent(account.backendBaseUrl)}:${encodeURIComponent(account.id)}`;
};

const readCachedWordbookSnapshot = (
  key = activeWordbookCacheKey(),
): CachedWordbookSnapshot | null => {
  if (!key) return null;
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    if (
      !value ||
      !Array.isArray(value.words) ||
      !Array.isArray(value.phrases)
    ) {
      return null;
    }
    return {
      etag: typeof value.etag === "string" ? value.etag : null,
      words: value.words,
      phrases: value.phrases,
    };
  } catch {
    return null;
  }
};

const syncedPreferenceKeySet = new Set<string>(SYNCED_PREFERENCE_KEYS);
const globalSettingKeySet = new Set<string>(Object.keys(DEFAULT_SETTINGS));

function filterDeviceSettings(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const settings = { ...input };
  delete settings.realtimeCaptionProvider;
  delete settings.realtimeCaptionWsUrl;
  // Never restore a conversation recipient from an unscoped device snapshot.
  delete settings.liveAssistantModel;
  return settings;
}

function toDesktopSettingsSnapshot(settings: GlobalSettings) {
  return {
    backendOverrideEnabled: settings.backendOverrideEnabled,
    backendBaseUrl: settings.backendBaseUrl,
    desktopRuntimeMode: settings.desktopRuntimeMode,
    cloudSyncEnabled: settings.cloudSyncEnabled,
    localMergeRequired: settings.localMergeRequired,
    transcriptionRemoteUrl: settings.transcriptionRemoteUrl,
    desktopContentDownloadDir: settings.desktopContentDownloadDir,
    uiLocalePreference: settings.uiLocalePreference,
    resolvedUiLocale: resolveWebUiLocale(
      settings.uiLocalePreference,
      readWebPreferredLanguages(),
    ).locale,
  };
}

const webSyncedPreferencesStorage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
  removeItem: (key: string) => localStorage.removeItem(key),
};

const subscribeActiveAccount = (listener: () => void) => {
  const unsubscribeScope = subscribeAuthSessionScope(listener);
  // First sign-in can create the registry profile before a scope is bound.
  const unsubscribeToken = subscribeAccessToken(listener);
  return () => {
    unsubscribeScope();
    unsubscribeToken();
  };
};
const getActiveAccountIdentity = () => {
  const account = getActiveAccountProfile();
  return account
    ? JSON.stringify([account.id, account.backendBaseUrl, account.status])
    : null;
};

export const GlobalProvider = ({ children }: { children: ReactNode }) => {
  const desktopRuntime = isDesktopRuntime();
  // A registry change must bind preferences without an unrelated settings edit.
  const activeAccountIdentity = useSyncExternalStore(
    subscribeActiveAccount,
    getActiveAccountIdentity,
    () => null,
  );
  const activeAccount = getActiveAccountProfile();
  const wordbookCacheKey = activeWordbookCacheKey(activeAccount);
  const wordbookSelectionGenerationRef = useRef(0);
  const syncedPreferences = useSyncedPreferences({
    account: activeAccount
      ? {
          backendOrigin: activeAccount.backendBaseUrl,
          userId: activeAccount.id,
        }
      : null,
    storage: webSyncedPreferencesStorage,
  });
  useDeferDesktopUpdate(
    syncedPreferences.data.syncStatus === "applying" ||
      syncedPreferences.data.syncStatus === "saving",
  );
  const { refreshPreferences } = syncedPreferences.actions;
  useEffect(() => {
    const refreshSelectedPreferences = () => {
      if (activeAccountIdentity === getActiveAccountIdentity()) {
        void refreshPreferences();
      }
    };
    // Desktop can restore its API runtime for the same saved profile after an
    // initial read failed. Profile identity alone does not observe this change.
    const unsubscribeScope = subscribeAuthSessionScope(
      refreshSelectedPreferences,
    );
    const unsubscribeToken = subscribeAccessToken((token) => {
      // Account selection can also precede login credentials becoming ready.
      if (token) refreshSelectedPreferences();
    });
    return () => {
      unsubscribeScope();
      unsubscribeToken();
    };
  }, [activeAccountIdentity, refreshPreferences]);
  const desktopSnapshotSaveTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);

  // Load settings from localStorage
  const [settings, setSettings] = useState<GlobalSettings>(() => {
    try {
      const saved = localStorage.getItem(WEB_SETTINGS_STORAGE_KEY);
      const parsed = saved
        ? (filterDeviceSettings(
            JSON.parse(saved) as Record<string, unknown>,
          ) as Partial<GlobalSettings>)
        : null;
      const cachedWordbookSnapshot = readCachedWordbookSnapshot();
      localStorage.removeItem("shared-wordbooks-active-v1");
      const normalized = parsed
        ? {
            ...parsed,
            betaFeaturesEnabled: parsed.betaFeaturesEnabled === true,
            podcastWordFocusEnabled: parsed.podcastWordFocusEnabled === true,
            showLiveAssistantShortcut:
              typeof parsed.showLiveAssistantShortcut === "boolean"
                ? parsed.showLiveAssistantShortcut
                : DEFAULT_SETTINGS.showLiveAssistantShortcut,
            lookupPronunciationSource: isLookupPronunciationSource(
              parsed.lookupPronunciationSource,
            )
              ? parsed.lookupPronunciationSource
              : "client",
            lookupPronunciationServerProvider:
              isLookupPronunciationServerProvider(
                parsed.lookupPronunciationServerProvider,
              )
                ? parsed.lookupPronunciationServerProvider
                : "default",
            lookupPronunciationClientVoice: isNanoVoice(
              parsed.lookupPronunciationClientVoice,
            )
              ? parsed.lookupPronunciationClientVoice
              : DEFAULT_NANO_VOICE,
            theme: normalizeThemePreference(parsed.theme),
            uiLocalePreference: normalizeUiLocalePreference(
              parsed.uiLocalePreference,
            ),
            learningLanguage: DEFAULT_SETTINGS.learningLanguage,
            explanationLocale: normalizeExplanationLocale(
              parsed.explanationLocale,
              DEFAULT_SETTINGS.explanationLocale,
            ),
            activeWordbookWords: cachedWordbookSnapshot?.words || [],
            activeWordbookPhrases: cachedWordbookSnapshot?.phrases || [],
            enabledDictionarySourceIds: Array.isArray(
              parsed.enabledDictionarySourceIds,
            )
              ? parsed.enabledDictionarySourceIds
              : [],
            enabledDictionarySourceSelectionExplicit:
              parsed.enabledDictionarySourceSelectionExplicit === true,
            contextualLookupMaxTurns: normalizeContextualLookupMaxTurns(
              parsed.contextualLookupMaxTurns,
            ),
          }
        : null;
      return saved ? { ...DEFAULT_SETTINGS, ...normalized } : DEFAULT_SETTINGS;
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "settings.local.load",
        severity: "warning",
      });
      return DEFAULT_SETTINGS;
    }
  });

  // Save settings to localStorage whenever they change
  useEffect(() => {
    try {
      const { liveAssistantModel: _, ...deviceSettings } = settings;
      localStorage.setItem(
        WEB_SETTINGS_STORAGE_KEY,
        JSON.stringify(deviceSettings),
      );
      if (wordbookCacheKey) {
        const cached = readCachedWordbookSnapshot(wordbookCacheKey);
        localStorage.setItem(
          wordbookCacheKey,
          JSON.stringify({
            etag: cached?.etag || null,
            words: settings.activeWordbookWords,
            phrases: settings.activeWordbookPhrases,
          }),
        );
      }
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "settings.local.save",
        severity: "warning",
      });
    }
  }, [settings, wordbookCacheKey]);

  useLayoutEffect(() => {
    wordbookSelectionGenerationRef.current += 1;
    const cached = readCachedWordbookSnapshot(wordbookCacheKey);
    setSettings((prev) => ({
      ...prev,
      // Withdraw the previous account's choice before the new journal hydrates.
      liveAssistantModel: undefined,
      activeWordbookWords: cached?.words || [],
      activeWordbookPhrases: cached?.phrases || [],
    }));
  }, [wordbookCacheKey]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const desktopSnapshot = await loadDesktopSettingsSnapshot();
        if (!desktopSnapshot || cancelled) {
          return;
        }

        setSettings((prev) => {
          const merged = {
            ...prev,
            ...(filterDeviceSettings(
              desktopSnapshot as DesktopSettingsSnapshot,
            ) as Partial<GlobalSettings>),
          };

          if (merged.desktopRuntimeMode === "local-only") {
            merged.backendOverrideEnabled = false;
            merged.backendBaseUrl = "";
          } else {
            // Keep renderer-local backend routing choice authoritative.
            // Desktop snapshot can be stale and should not silently flip API origin.
            merged.backendOverrideEnabled = prev.backendOverrideEnabled;
            merged.backendBaseUrl = prev.backendBaseUrl;
          }

          return merged;
        });
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "settings.desktop_snapshot.load",
          severity: "warning",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [desktopRuntime]);

  useEffect(() => {
    if (!syncedPreferences.data.hydrated) {
      return;
    }
    const incoming = syncedPreferences.data.preferences;
    if (Object.keys(incoming).length === 0 && !activeAccount) {
      return;
    }

    setSettings((prev) => {
      const explicit =
        syncedPreferences.data.configuredKeys?.includes(
          "enabledDictionarySourceIds",
        ) === true ||
        (Array.isArray(incoming.enabledDictionarySourceIds) &&
          incoming.enabledDictionarySourceIds.length > 0);
      const next = { ...prev };
      let changed = false;
      if (
        activeAccount ||
        Object.hasOwn(incoming, "enabledDictionarySourceIds")
      ) {
        next.enabledDictionarySourceSelectionExplicit = explicit;
        if (
          !Object.hasOwn(incoming, "enabledDictionarySourceIds") &&
          prev.enabledDictionarySourceIds.length > 0
        ) {
          next.enabledDictionarySourceIds = [];
        }
        changed =
          next.enabledDictionarySourceSelectionExplicit !==
            prev.enabledDictionarySourceSelectionExplicit ||
          next.enabledDictionarySourceIds !== prev.enabledDictionarySourceIds;
      }
      for (const [key, value] of Object.entries(incoming)) {
        if (!globalSettingKeySet.has(key)) {
          continue;
        }
        const settingKey = key as keyof GlobalSettings;
        if (key === "explanationLocale" && value === null) {
          continue;
        }
        const normalizedValue =
          key === "theme"
            ? normalizeThemePreference(value)
            : key === "uiLocalePreference"
              ? normalizeUiLocalePreference(value)
              : key === "explanationLocale" && isExplanationLocale(value)
                ? value
                : value;
        if (next[settingKey] !== normalizedValue) {
          (next as Record<string, unknown>)[key] = normalizedValue;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    syncedPreferences.data.hydrated,
    syncedPreferences.data.preferences,
    syncedPreferences.data.configuredKeys,
    activeAccount,
  ]);

  useEffect(() => {
    if (
      !activeAccount ||
      !syncedPreferences.data.hydrated ||
      syncedPreferences.data.preferences.explanationLocale !== null
    ) {
      return;
    }

    const initialLocale = resolveInitialExplanationLocale(
      readWebPreferredLanguages(),
    );
    setSettings((current) =>
      current.explanationLocale === initialLocale
        ? current
        : { ...current, explanationLocale: initialLocale },
    );
    void syncedPreferences.actions.updatePreference(
      "explanationLocale",
      initialLocale,
    );
  }, [
    activeAccount,
    syncedPreferences.actions,
    syncedPreferences.data.hydrated,
    syncedPreferences.data.preferences.explanationLocale,
  ]);

  useEffect(() => {
    let cancelled = false;
    const selectedGeneration = wordbookSelectionGenerationRef.current;
    const selectedCacheKey = wordbookCacheKey;

    const sameWords = (a: string[], b: string[]) => {
      if (a.length !== b.length) {
        return false;
      }
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
          return false;
        }
      }
      return true;
    };

    const refresh = async () => {
      try {
        if (!selectedCacheKey) return;
        const cached = readCachedWordbookSnapshot(selectedCacheKey);
        const data = await getActiveWordbookEntries(cached?.etag);
        if (data.notModified || !data.snapshot) return;
        const nextWords = Array.isArray(data.snapshot.words)
          ? data.snapshot.words
          : [];
        const nextPhrases = Array.isArray(data.snapshot.phrases)
          ? data.snapshot.phrases
          : [];
        localStorage.setItem(
          selectedCacheKey,
          JSON.stringify({
            etag: data.etag,
            words: nextWords,
            phrases: nextPhrases,
          }),
        );
        if (
          cancelled ||
          selectedGeneration !== wordbookSelectionGenerationRef.current
        ) {
          return;
        }

        setSettings((prev) => {
          const prevWords = prev.activeWordbookWords || [];
          const prevPhrases = prev.activeWordbookPhrases || [];
          if (
            sameWords(prevWords, nextWords) &&
            sameWords(prevPhrases, nextPhrases)
          ) {
            return prev;
          }
          return {
            ...prev,
            activeWordbookWords: nextWords,
            activeWordbookPhrases: nextPhrases,
          };
        });
      } catch {
        // Not authenticated or transient network failure; keep local settings.
      }
    };
    void refresh();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [wordbookCacheKey]);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    if (desktopSnapshotSaveTimerRef.current) {
      clearTimeout(desktopSnapshotSaveTimerRef.current);
    }

    desktopSnapshotSaveTimerRef.current = setTimeout(() => {
      desktopSnapshotSaveTimerRef.current = null;
      void patchDesktopSettingsSnapshot(toDesktopSettingsSnapshot(settings));
    }, 500);

    return () => {
      if (desktopSnapshotSaveTimerRef.current) {
        clearTimeout(desktopSnapshotSaveTimerRef.current);
        desktopSnapshotSaveTimerRef.current = null;
      }
    };
  }, [desktopRuntime, settings]);

  useEffect(() => {
    initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: settings.backendOverrideEnabled,
      backendBaseUrl: settings.backendBaseUrl,
    });
  }, [settings.backendBaseUrl, settings.backendOverrideEnabled]);

  useLayoutEffect(() => {
    let cancelled = false;
    const synchronizeLocale = () => {
      void synchronizeWebUiLocale(settings.uiLocalePreference).catch(
        (error) => {
          if (!cancelled) {
            reportWebActionFailure(error, {
              operation: "settings.ui_locale.apply",
              severity: "warning",
            });
          }
        },
      );
    };

    synchronizeLocale();
    if (settings.uiLocalePreference === "system") {
      window.addEventListener("languagechange", synchronizeLocale);
    }
    return () => {
      cancelled = true;
      window.removeEventListener("languagechange", synchronizeLocale);
    };
  }, [settings.uiLocalePreference]);

  const { updatePreference } = syncedPreferences.actions;
  const updateSetting = useCallback(
    <K extends keyof GlobalSettings>(key: K, value: GlobalSettings[K]) => {
      const normalizedValue = (
        key === "learningLanguage"
          ? "en"
          : key === "theme"
            ? normalizeThemePreference(value)
            : key === "uiLocalePreference"
              ? normalizeUiLocalePreference(value)
              : key === "explanationLocale"
                ? normalizeExplanationLocale(value, settings.explanationLocale)
                : value
      ) as GlobalSettings[K];
      setSettings((prev) => ({
        ...prev,
        [key]: normalizedValue,
        ...(key === "enabledDictionarySourceIds"
          ? { enabledDictionarySourceSelectionExplicit: true }
          : {}),
      }));
      if (syncedPreferenceKeySet.has(String(key))) {
        void updatePreference(key as never, normalizedValue);
      }
    },
    [settings.explanationLocale, updatePreference],
  );

  const value = useMemo(
    () => ({
      state: {
        settings,
        preferencesHydrated:
          syncedPreferences.data.hydrated &&
          (syncedPreferences.data.preferences.lookupPronunciationSource ===
            undefined ||
            syncedPreferences.data.preferences.lookupPronunciationSource ===
              settings.lookupPronunciationSource),
      },
      actions: { updateSetting },
    }),
    [
      settings,
      updateSetting,
      syncedPreferences.data.hydrated,
      syncedPreferences.data.preferences.lookupPronunciationSource,
    ],
  );

  return (
    <GlobalContext.Provider value={value}>
      <WebThemeProvider theme={settings.theme}>
        <ToastProvider>{children}</ToastProvider>
      </WebThemeProvider>
    </GlobalContext.Provider>
  );
};

export const useOptionalGlobalState = () => useContext(GlobalContext);

export const useGlobalState = () => {
  const context = useOptionalGlobalState();
  if (!context) {
    throw new Error("useGlobalState must be used within a GlobalProvider");
  }
  return context;
};
