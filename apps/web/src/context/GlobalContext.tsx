/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useContext,
  useState,
  useMemo,
  useEffect,
  useRef,
} from "react";
import type { ReactNode } from "react";
import { ToastProvider } from "../components/ui/Toast";
import {
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
  saveDesktopSettingsSnapshot,
  type DesktopSettingsSnapshot,
} from "../utils/desktopBridge";
import { getActiveWordbookWords } from "../api/userSettings";
import { initializeAuthBaseUrlFromSettings } from "../api/auth";

export interface GlobalSettings {
  autoPronounce: boolean;
  autoAddLookupToReview: boolean;
  markerModePrefetchExplanation: boolean;
  activeWordbookWords: string[];
  podcastSpeed: number;
  podcastProxyPlaybackEnabled: boolean;
  podcastKeymapMode: "standard" | "vim";
  focusListeningQuickMarkEnabled: boolean;
  unclearMarkAutoReplayCount: number;
  focusListeningTranscriptRevealOnDemand: boolean;
  collocationDisplayLevel: "basic" | "core" | "full";
  backendOverrideEnabled: boolean;
  backendBaseUrl: string;
  desktopRuntimeMode: "unset" | "cloud" | "local-only" | "self-hosted";
  cloudSyncEnabled: boolean;
  localMergeRequired: boolean;
  realtimeCaptionProvider: string;
  realtimeCaptionWsUrl: string;
  transcriptionRemoteUrl: string;
  enabledDictionarySourceIds: string[];
  desktopContentDownloadDir?: string;
}

interface GlobalContextValue {
  state: {
    settings: GlobalSettings;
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
  autoPronounce: true,
  autoAddLookupToReview: true,
  markerModePrefetchExplanation: true,
  activeWordbookWords: [] as string[],
  podcastSpeed: 1.0,
  podcastProxyPlaybackEnabled: false,
  podcastKeymapMode: "vim" as const,
  focusListeningQuickMarkEnabled: true,
  unclearMarkAutoReplayCount: 2,
  focusListeningTranscriptRevealOnDemand: true,
  collocationDisplayLevel: "core" as const,
  backendOverrideEnabled: false,
  backendBaseUrl: "",
  desktopRuntimeMode: "unset" as const,
  cloudSyncEnabled: false,
  localMergeRequired: false,
  realtimeCaptionProvider: "",
  realtimeCaptionWsUrl: "",
  transcriptionRemoteUrl: "",
  enabledDictionarySourceIds: [] as string[],
  desktopContentDownloadDir: "",
};

export const GlobalProvider = ({ children }: { children: ReactNode }) => {
  const desktopRuntime = isDesktopRuntime();
  const desktopSnapshotSaveTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);

  // Load settings from localStorage
  const [settings, setSettings] = useState<GlobalSettings>(() => {
    try {
      const saved = localStorage.getItem("user_settings");
      const parsed = saved
        ? (JSON.parse(saved) as Partial<GlobalSettings>)
        : null;
      const normalized = parsed
        ? {
            ...parsed,
            activeWordbookWords: Array.isArray(parsed.activeWordbookWords)
              ? parsed.activeWordbookWords
              : Array.isArray(
                    (
                      parsed as unknown as {
                        readingCustomWordbookWords?: string[];
                      }
                    ).readingCustomWordbookWords,
                  )
                ? (
                    parsed as unknown as {
                      readingCustomWordbookWords?: string[];
                    }
                  ).readingCustomWordbookWords || []
                : [],
            enabledDictionarySourceIds: Array.isArray(
              parsed.enabledDictionarySourceIds,
            )
              ? parsed.enabledDictionarySourceIds
              : [],
          }
        : null;
      return saved ? { ...DEFAULT_SETTINGS, ...normalized } : DEFAULT_SETTINGS;
    } catch (e) {
      console.warn("Failed to load settings:", e);
      return DEFAULT_SETTINGS;
    }
  });

  // Save settings to localStorage whenever they change
  useEffect(() => {
    try {
      localStorage.setItem("user_settings", JSON.stringify(settings));
    } catch (e) {
      console.warn("Failed to save settings:", e);
    }
  }, [settings]);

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
            ...(desktopSnapshot as DesktopSettingsSnapshot),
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
      } catch (e) {
        console.warn("Failed to load desktop settings snapshot:", e);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [desktopRuntime]);

  useEffect(() => {
    let cancelled = false;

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

    (async () => {
      try {
        const data = await getActiveWordbookWords();
        const nextWords = Array.isArray(data?.words) ? data.words : [];
        if (cancelled) {
          return;
        }

        setSettings((prev) => {
          const prevWords = prev.activeWordbookWords || [];
          if (sameWords(prevWords, nextWords)) {
            return prev;
          }
          return {
            ...prev,
            activeWordbookWords: nextWords,
          };
        });
      } catch {
        // Not authenticated or transient network failure; keep local settings.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!desktopRuntime) {
      return;
    }

    if (desktopSnapshotSaveTimerRef.current) {
      clearTimeout(desktopSnapshotSaveTimerRef.current);
    }

    desktopSnapshotSaveTimerRef.current = setTimeout(() => {
      desktopSnapshotSaveTimerRef.current = null;
      void saveDesktopSettingsSnapshot(
        settings as unknown as Record<string, unknown>,
      );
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

  const updateSetting = <K extends keyof GlobalSettings>(
    key: K,
    value: GlobalSettings[K],
  ) => {
    setSettings((prev) => ({
      ...prev,
      [key]: value,
    }));
  };

  const value = useMemo(
    () => ({
      state: { settings },
      actions: { updateSetting },
    }),
    [settings],
  );

  return (
    <GlobalContext.Provider value={value}>
      <ToastProvider>{children}</ToastProvider>
    </GlobalContext.Provider>
  );
};

export const useGlobalState = () => {
  const context = useContext(GlobalContext);
  if (!context) {
    throw new Error("useGlobalState must be used within a GlobalProvider");
  }
  return context;
};
