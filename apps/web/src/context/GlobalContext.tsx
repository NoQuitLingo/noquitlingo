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
} from "../utils/desktopBridge";

export interface GlobalSettings {
  autoPronounce: boolean;
  autoAddLookupToReview: boolean;
  podcastSpeed: number;
  podcastKeymapMode: "standard" | "vim";
  focusListeningQuickMarkEnabled: boolean;
  unclearMarkAutoReplayCount: number;
  focusListeningTranscriptRevealOnDemand: boolean;
  collocationDisplayLevel: "basic" | "core" | "full";
  transcriptionRemoteEnabled: boolean;
  transcriptionRemoteProvider: "custom" | "aliyun_official" | "faster_whisper";
  transcriptionRemoteUrl: string;
  transcriptionRemoteApiKey?: string;
  transcriptionRemoteAliyunApiKey?: string;
  transcriptionRemoteModel?: string;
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
  podcastSpeed: 1.0,
  podcastKeymapMode: "vim" as const,
  focusListeningQuickMarkEnabled: true,
  unclearMarkAutoReplayCount: 2,
  focusListeningTranscriptRevealOnDemand: true,
  collocationDisplayLevel: "core" as const,
  transcriptionRemoteEnabled: false,
  transcriptionRemoteProvider: "aliyun_official" as const,
  transcriptionRemoteUrl: "",
  transcriptionRemoteApiKey: "",
  transcriptionRemoteAliyunApiKey: "",
  transcriptionRemoteModel: "fun-asr",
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
      return saved ? { ...DEFAULT_SETTINGS, ...parsed } : DEFAULT_SETTINGS;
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

        setSettings((prev) => ({
          ...prev,
          ...(desktopSnapshot as Partial<GlobalSettings>),
        }));
      } catch (e) {
        console.warn("Failed to load desktop settings snapshot:", e);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [desktopRuntime]);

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
