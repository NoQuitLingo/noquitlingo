import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { normalizeBackendOrigin } from "@lumoralingo/shared";
import {
  initializeAuthBaseUrlFromSettings,
  persistStoredBackendOverrideSettings,
} from "../api/auth";
import {
  ensureDesktopLocalProfile,
  getDesktopLocalProfile,
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
  patchDesktopSettingsSnapshot,
  type DesktopLocalProfile,
  type DesktopSettingsSnapshot,
} from "../utils/desktopBridge";
import { rememberDesktopLocalProfileForResourceUrls } from "../utils/mediaUrl";

export type DesktopRuntimeMode =
  "unset" | "cloud" | "local-only" | "self-hosted";

type RuntimeSettings = DesktopSettingsSnapshot & {
  desktopRuntimeMode: DesktopRuntimeMode;
  backendBaseUrl: string;
  cloudSyncEnabled: boolean;
  localMergeRequired: boolean;
};

type RuntimeSettingsPatch = Partial<RuntimeSettings>;

type DesktopRuntimeContextValue = {
  isDesktop: boolean;
  loading: boolean;
  desktopRuntimeMode: DesktopRuntimeMode;
  settings: RuntimeSettings;
  localProfile: DesktopLocalProfile | null;
  officialCloudApiOrigin: string;
  cloudChoiceAvailable: boolean;
  refresh: () => Promise<void>;
  saveRuntimeSettings: (
    patch: RuntimeSettingsPatch,
  ) => Promise<RuntimeSettings>;
  chooseLocalOnly: () => Promise<void>;
  chooseCloud: () => Promise<boolean>;
  chooseSelfHosted: (backendOrigin: string) => Promise<boolean>;
};

const DEFAULT_RUNTIME_SETTINGS: RuntimeSettings = {
  desktopRuntimeMode: "unset",
  backendBaseUrl: "",
  backendOverrideEnabled: false,
  cloudSyncEnabled: false,
  localMergeRequired: false,
};

const DesktopRuntimeContext = createContext<DesktopRuntimeContextValue | null>(
  null,
);

function normalizeRuntimeMode(value: unknown): DesktopRuntimeMode {
  return value === "cloud" ||
    value === "local-only" ||
    value === "self-hosted" ||
    value === "unset"
    ? value
    : "unset";
}

function normalizeRuntimeSettings(
  snapshot: DesktopSettingsSnapshot | null,
): RuntimeSettings {
  return {
    ...DEFAULT_RUNTIME_SETTINGS,
    ...(snapshot || {}),
    desktopRuntimeMode: normalizeRuntimeMode(snapshot?.desktopRuntimeMode),
    backendBaseUrl:
      typeof snapshot?.backendBaseUrl === "string"
        ? snapshot.backendBaseUrl.trim()
        : "",
    cloudSyncEnabled:
      typeof snapshot?.cloudSyncEnabled === "boolean"
        ? snapshot.cloudSyncEnabled
        : false,
    localMergeRequired:
      typeof snapshot?.localMergeRequired === "boolean"
        ? snapshot.localMergeRequired
        : false,
  };
}

function getOfficialCloudApiOrigin(): string {
  const raw =
    import.meta.env.VITE_LUMORALINGO_CLOUD_API_ORIGIN ||
    import.meta.env.VITE_OFFICIAL_CLOUD_API_ORIGIN ||
    "";
  if (!raw.trim()) {
    return "";
  }

  try {
    return normalizeBackendOrigin(raw);
  } catch {
    return "";
  }
}

function localOnlyModeSupportedByBackend(
  backendMode: string | undefined,
): boolean {
  return backendMode === "managed" || backendMode === "sidecar";
}

export function DesktopRuntimeProvider({ children }: { children: ReactNode }) {
  const desktop = isDesktopRuntime();
  const [settings, setSettings] = useState<RuntimeSettings>(
    DEFAULT_RUNTIME_SETTINGS,
  );
  const [localProfile, setLocalProfile] = useState<DesktopLocalProfile | null>(
    null,
  );
  const [loading, setLoading] = useState(desktop);
  const officialCloudApiOrigin = getOfficialCloudApiOrigin();

  const refresh = useCallback(async () => {
    if (!desktop) {
      setSettings({
        ...DEFAULT_RUNTIME_SETTINGS,
        desktopRuntimeMode: "cloud",
      });
      setLocalProfile(null);
      rememberDesktopLocalProfileForResourceUrls(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      let snapshot = normalizeRuntimeSettings(
        await loadDesktopSettingsSnapshot(),
      );
      const runtimeInfo = await getDesktopRuntimeInfo();
      if (
        snapshot.desktopRuntimeMode === "local-only" &&
        !localOnlyModeSupportedByBackend(runtimeInfo?.backendMode)
      ) {
        snapshot = normalizeRuntimeSettings({
          ...snapshot,
          desktopRuntimeMode: "self-hosted",
          backendBaseUrl:
            runtimeInfo?.backendBaseUrl || snapshot.backendBaseUrl,
          backendOverrideEnabled: true,
          cloudSyncEnabled: true,
        });
      }
      setSettings(snapshot);
      if (snapshot.desktopRuntimeMode === "local-only") {
        const profile =
          (await getDesktopLocalProfile()) ||
          (await ensureDesktopLocalProfile({
            displayName: "Local Profile",
            bindingState: "local_only",
          }));
        setLocalProfile(profile);
        rememberDesktopLocalProfileForResourceUrls(profile);
      } else {
        setLocalProfile(null);
        rememberDesktopLocalProfileForResourceUrls(null);
      }
    } finally {
      setLoading(false);
    }
  }, [desktop]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const persistRuntimeSettings = useCallback(
    async (patch: RuntimeSettingsPatch): Promise<RuntimeSettings> => {
      let next: RuntimeSettings;
      if (desktop) {
        const committed = await patchDesktopSettingsSnapshot(patch);
        if (!committed) {
          throw new Error("Desktop settings could not be saved.");
        }
        next = normalizeRuntimeSettings(committed);
      } else {
        next = normalizeRuntimeSettings({
          ...settings,
          ...patch,
        });
      }
      if ("backendOverrideEnabled" in patch || "backendBaseUrl" in patch) {
        persistStoredBackendOverrideSettings({
          backendOverrideEnabled: Boolean(next.backendOverrideEnabled),
          backendBaseUrl: next.backendBaseUrl,
        });
      }
      setSettings(next);
      return next;
    },
    [desktop, settings],
  );

  const chooseLocalOnly = useCallback(async () => {
    const next = await persistRuntimeSettings({
      desktopRuntimeMode: "local-only",
      backendBaseUrl: "",
      backendOverrideEnabled: false,
      cloudSyncEnabled: false,
      localMergeRequired: false,
    });
    initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: false,
      backendBaseUrl: "",
    });
    if (next.desktopRuntimeMode === "local-only") {
      const profile = await ensureDesktopLocalProfile({
        displayName: "Local Profile",
        bindingState: "local_only",
      });
      setLocalProfile(profile);
      rememberDesktopLocalProfileForResourceUrls(profile);
    }
  }, [persistRuntimeSettings]);

  const chooseCloud = useCallback(async (): Promise<boolean> => {
    if (!officialCloudApiOrigin) {
      return false;
    }
    await persistRuntimeSettings({
      desktopRuntimeMode: "cloud",
      backendBaseUrl: officialCloudApiOrigin,
      backendOverrideEnabled: true,
      cloudSyncEnabled: true,
      localMergeRequired: false,
    });
    initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: true,
      backendBaseUrl: officialCloudApiOrigin,
    });
    setLocalProfile(null);
    rememberDesktopLocalProfileForResourceUrls(null);
    return true;
  }, [officialCloudApiOrigin, persistRuntimeSettings]);

  const chooseSelfHosted = useCallback(
    async (backendOrigin: string): Promise<boolean> => {
      let normalizedOrigin = "";
      try {
        normalizedOrigin = normalizeBackendOrigin(backendOrigin);
      } catch {
        return false;
      }

      await persistRuntimeSettings({
        desktopRuntimeMode: "self-hosted",
        backendBaseUrl: normalizedOrigin,
        backendOverrideEnabled: true,
        cloudSyncEnabled: true,
        localMergeRequired: false,
      });
      initializeAuthBaseUrlFromSettings({
        backendOverrideEnabled: true,
        backendBaseUrl: normalizedOrigin,
      });
      setLocalProfile(null);
      rememberDesktopLocalProfileForResourceUrls(null);
      return true;
    },
    [persistRuntimeSettings],
  );

  const value = useMemo(
    () => ({
      isDesktop: desktop,
      loading,
      desktopRuntimeMode: settings.desktopRuntimeMode,
      settings,
      localProfile,
      officialCloudApiOrigin,
      cloudChoiceAvailable: Boolean(officialCloudApiOrigin),
      refresh,
      saveRuntimeSettings: persistRuntimeSettings,
      chooseLocalOnly,
      chooseCloud,
      chooseSelfHosted,
    }),
    [
      chooseCloud,
      chooseLocalOnly,
      chooseSelfHosted,
      desktop,
      loading,
      localProfile,
      officialCloudApiOrigin,
      persistRuntimeSettings,
      refresh,
      settings,
    ],
  );

  return (
    <DesktopRuntimeContext.Provider value={value}>
      {children}
    </DesktopRuntimeContext.Provider>
  );
}

export function useDesktopRuntime() {
  const context = useContext(DesktopRuntimeContext);
  if (!context) {
    throw new Error(
      "useDesktopRuntime must be used within DesktopRuntimeProvider",
    );
  }
  return context;
}

export function useOptionalDesktopRuntime() {
  return useContext(DesktopRuntimeContext);
}
