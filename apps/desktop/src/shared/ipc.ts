import type { SupportedUiLocale, UiLocalePreference } from "@noquitlingo/i18n";
import type { ThemePreference } from "@noquitlingo/shared/theme";
import type { UpdateCommand, UpdateState } from "@noquitlingo/shared/updates";
import type {
  LocalCommit,
  LocalDataStorage,
} from "@noquitlingo/shared/local-data";
import type {
  CacheEntry,
  CacheDomain,
  CacheDenialReason,
  CacheInvalidation,
  CacheStorageSnapshot,
  CacheStorageReadOptions,
  CacheCommitResult,
  CacheUsage,
  MediaEntry,
  MediaInvalidation,
} from "@noquitlingo/shared/client-cache";
import type {
  ActivityHubSnapshotV1,
  ActivityNarrationItemV1,
  ActivityProducerFrameV1,
} from "@noquitlingo/shared/current-activity";
import { CONTEXT_INSPECTOR_IPC_CHANNELS } from "./contextInspectorIpcChannels";
import { MAIN_IPC_CHANNELS } from "./mainIpcChannels";

export type DesktopNetworkSettings = {
  trustedDnsCidrs: string[];
};

export const UPDATE_IPC_CHANNELS = {
  requestCheck: "desktop:updates:request-check",
  getState: "desktop:updates:get-state",
  dispatch: "desktop:updates:dispatch",
  changed: "desktop:updates:changed",
} as const;

export const IPC_CHANNELS = {
  ...MAIN_IPC_CHANNELS,
  ...CONTEXT_INSPECTOR_IPC_CHANNELS,
} as const;

export type CurrentActivityHubStateV1 = ActivityHubSnapshotV1 & {
  narration?: ActivityNarrationItemV1;
};

export type CurrentActivityInspectorStateV1 = CurrentActivityHubStateV1 & {
  uiLocale: SupportedUiLocale;
};

export type ContextInspectorPointerMode =
  "interactive" | "passthrough" | "dragging";

export type ContextInspectorSurfaceRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ContextInspectorCursorPoint = { x: number; y: number };

export type NoQuitLingoContextInspectorApi = {
  getState: () => Promise<CurrentActivityInspectorStateV1>;
  subscribe: (
    listener: (state: CurrentActivityInspectorStateV1) => void,
  ) => () => void;
  setPointerMode: (mode: ContextInspectorPointerMode) => void;
  setSurfaceRegions: (
    regions: ContextInspectorSurfaceRect[],
    layout: string,
  ) => void;
  getCursorScreenPoint: () => Promise<ContextInspectorCursorPoint>;
  ready: () => void;
  close: () => void;
};

export type DesktopRendererLogLevel =
  "log" | "warn" | "error" | "info" | "debug";

export type DesktopRendererLogCategory =
  | "user_input"
  | "agent_output"
  | "function_call"
  | "audio"
  | "network"
  | "lifecycle"
  | "general";

export type DesktopRendererLogPayload = {
  level: DesktopRendererLogLevel;
  message: string;
  data: Record<string, string | undefined>;
  category: DesktopRendererLogCategory;
  timestamp: string;
};

export type DesktopRuntimeMode =
  "unset" | "cloud" | "local-only" | "self-hosted";

export type DesktopProviderDomain =
  "ai" | "voice" | "ocr" | "transcription" | "realtime_caption";

export type DesktopProviderMode = "disabled" | "local" | "remote";

export type DesktopProviderConfig = {
  mode: DesktopProviderMode;
  provider?: string;
  endpointUrl?: string;
  configured: boolean;
};

export type DesktopProviderSettings = Partial<
  Record<DesktopProviderDomain, DesktopProviderConfig>
>;

export type DesktopProviderSettingsPatch = Partial<
  Record<DesktopProviderDomain, Partial<DesktopProviderConfig>>
>;

export type DesktopSettingsPatch = Record<string, unknown> & {
  network?: DesktopNetworkSettings;
  desktopRuntimeMode?: DesktopRuntimeMode;
  uiLocalePreference?: UiLocalePreference;
  resolvedUiLocale?: SupportedUiLocale;
  backendBaseUrl?: string;
  backendOverrideEnabled?: boolean;
  cloudSyncEnabled?: boolean;
  localMergeRequired?: boolean;
  dictionaryArtifactDir?: string;
  providerSettings?: DesktopProviderSettingsPatch;
  contextInspectorEnabled?: boolean;
};

export type DesktopSettingsSnapshot = Record<string, unknown> & {
  network?: DesktopNetworkSettings;
  desktopRuntimeMode: DesktopRuntimeMode;
  uiLocalePreference: UiLocalePreference;
  resolvedUiLocale: SupportedUiLocale;
  backendBaseUrl: string;
  backendOverrideEnabled?: boolean;
  cloudSyncEnabled: boolean;
  localMergeRequired: boolean;
  dictionaryArtifactDir?: string;
  providerSettings?: DesktopProviderSettings;
  contextInspectorEnabled: boolean;
};

export type RuntimeInfo = {
  platform: NodeJS.Platform;
  appVersion: string;
  desktopRuntimeMode: DesktopRuntimeMode;
  cloudSyncEnabled: boolean;
  localMergeRequired: boolean;
  recoveryFallback: boolean;
  backendMode: string;
  backendBaseUrl: string;
  backendIsLocal: boolean;
  /** Loopback backend used only for device-local content discovery and media. */
  localContentBaseUrl?: string;
  contentRoot?: string;
  dictionaryMode: "external" | "managed" | "sidecar" | "off";
  dictionaryBaseUrl: string;
  dictionaryIsLocal: boolean;
  appUrl: string;
  logPath: string;
};

export type LocalProfileBindingState =
  "local_only" | "cloud_login_no_merge" | "merge_pending" | "merged";

export type DesktopLocalRecoveryResult =
  | { status: "completed" | "cancelled" }
  | { status: "failed"; reason: "busy" | "unavailable" | "failed" };

export type DesktopLocalProfile = {
  localProfileId: string;
  deviceId: string;
  displayName: string;
  cloudAccountId: string | null;
  bindingState: LocalProfileBindingState;
  createdAt: string;
  updatedAt: string;
};

export type EnsureLocalProfileRequest = {
  displayName?: string;
  bindingState?: LocalProfileBindingState;
};

export type DesktopProfileStoreStatus = {
  available: boolean;
  databasePath: string;
  schemaVersion: number;
  profileCount: number;
  pendingSyncCount: number;
  lastError?: string;
};

export type DesktopTaskCategory = "download" | "transcript";
export type DesktopTaskStatus = "in_progress" | "error" | "done";
export type DesktopTaskSummary = {
  running: number;
  failed: number;
};

export type DesktopTaskRecord = {
  id: string;
  title: string;
  category: DesktopTaskCategory;
  status: DesktopTaskStatus;
  detail?: string;
  updatedAt: string;
};

export type DesktopTaskInput = {
  id: string;
  title: string;
  category: DesktopTaskCategory;
  status: DesktopTaskStatus;
  detail?: string;
};

export type NativePathName =
  "home" | "downloads" | "documents" | "desktop" | "temp" | "appData";

export type DialogFileFilter = {
  name: string;
  extensions: string[];
};

export type OpenFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
  multiSelections?: boolean;
};

export type OpenDirectoryDialogRequest = {
  title?: string;
  defaultPath?: string;
};

export type PickFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
};

export type PickedFilePayload = {
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type ReadBinaryFilePayload = {
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type SaveFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  defaultFileName?: string;
  filters?: DialogFileFilter[];
  dataBase64: string;
};

export type SaveFileToPathRequest = {
  directoryPath: string;
  fileName: string;
  dataBase64: string;
};

export type DownloadPodcastEpisodeToPathRequest = {
  transferId: string;
  url: string;
  directoryPath: string;
  fileName: string;
  headers?: Record<string, string>;
};

export type CancelPodcastEpisodeDownloadToPathRequest = {
  transferId: string;
};

export type PodcastDownloadProgressPayload = {
  transferId: string;
  received: number;
  total: number;
};

export type DesktopAudiobookDownloadIdentity = {
  ownerScope: string;
  bookId: string;
  trackId: string;
  sourceRevision: string;
};

export type StoreDesktopAudiobookDownloadRequest =
  DesktopAudiobookDownloadIdentity & {
    transferId: string;
    /** Same-backend signed download-source capability, never a publisher URL. */
    sourceUrl: string;
  };

export type DesktopAudiobookDownloadProgressPayload = {
  transferId: string;
  received: number;
  total: number | null;
};

export type DesktopAudiobookDownloadResult = {
  ok: boolean;
  storageRef?: string;
  byteSize?: number;
  sha256?: string;
  contentType?: string;
  errorCode?:
    | "source_unavailable"
    | "account_changed"
    | "cancelled"
    | "invalid_request"
    | "network_failed"
    | "verification_failed"
    | "write_failed";
};

export type CancelDesktopAudiobookDownloadRequest = {
  transferId: string;
};

export type DesktopAudiobookDownloadStorageRequest =
  DesktopAudiobookDownloadIdentity;

export type DesktopAudiobookOwnerRequest = {
  ownerScope: string;
};

export type SaveFileToPathResult = {
  ok: boolean;
  savedPath?: string;
  errorCode?:
    "invalid_request" | "write_failed" | "cancelled" | "insecure_audio_source";
};

export type DesktopNotificationRequest = {
  title: string;
  body: string;
};

export type WriteTextFileRequest = {
  filePath: string;
  content: string;
};

export type DesktopPathStat = {
  exists: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
};

export type DesktopDirectoryEntry = {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
};

export type DesktopDirectoryPage =
  | {
      status: "complete" | "unavailable";
      entries: DesktopDirectoryEntry[];
      nextCursor: null;
    }
  | {
      status: "partial";
      entries: DesktopDirectoryEntry[];
      nextCursor: string;
    };

export type NoQuitLingoDesktopApi = {
  connectedOnly: boolean;
  comicOcr?: import("./comicOcr").ComicOcrApi;
  podcastTranscription?: import("./podcastTranscription").PodcastTranscriptionApi;
  updates?: {
    onCheckRequested(listener: () => void): () => void;
    getState(): Promise<UpdateState | null>;
    dispatch(command: UpdateCommand): Promise<UpdateState | null>;
    subscribe(listener: (state: UpdateState) => void): () => void;
  };
  localDictionaries: import("@noquitlingo/shared/local-dictionaries").LocalDictionaryPort;
  mediaCache: {
    read(
      scope: string,
      key: string,
    ): Promise<{
      generation: number;
      entry: MediaEntry | null;
      file: { uri: string; bytes: number } | null;
    }>;
    commit(
      entry: Omit<MediaEntry, "fileId">,
      bytes: Uint8Array,
      generation: number,
    ): Promise<"stored" | "obsolete" | "rejected">;
    revalidate(
      entry: MediaEntry,
      generation: number,
    ): Promise<"stored" | "obsolete" | "rejected">;
    invalidate(
      scope: string,
      key?: string,
      reason?: CacheDenialReason,
    ): Promise<void>;
    subscribe(listener: (change: MediaInvalidation) => void): () => void;
    usage(scope?: string): Promise<CacheUsage>;
    repair(): Promise<void>;
  };
  localData: Omit<LocalDataStorage, "apply"> & {
    // Electron does not preserve custom Error types across the IPC boundary.
    apply(
      ...args: Parameters<LocalDataStorage["apply"]>
    ): Promise<LocalCommit | { status: "conflict" }>;
  };
  clientCache: {
    read: (
      scope: string,
      key: string,
      options?: CacheStorageReadOptions,
    ) => Promise<CacheStorageSnapshot>;
    commit: (
      entry: CacheEntry,
      generation: number,
    ) => Promise<CacheCommitResult>;
    invalidate: (
      scope: string,
      domains?: readonly CacheDomain[],
      reason?: CacheDenialReason,
      mode?: CacheInvalidation["mode"],
    ) => Promise<void>;
    usage: (
      scope?: string,
      domains?: readonly CacheDomain[],
    ) => Promise<CacheUsage>;
    subscribe: (listener: (change: CacheInvalidation) => void) => () => void;
  };
  platform: NodeJS.Platform;
  retryLoad: () => void;
  writeRendererLog: (payload: DesktopRendererLogPayload) => Promise<boolean>;
  openLogDir: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
  bindBackend?: (
    slot: "active" | "sign-in",
    origin: string | null,
  ) => Promise<string | null>;
  createLocalRecoveryArchive: () => Promise<DesktopLocalRecoveryResult>;
  restoreLocalRecoveryArchive: () => Promise<DesktopLocalRecoveryResult>;
  profileStoreGetStatus: () => Promise<DesktopProfileStoreStatus>;
  getLocalProfile: () => Promise<DesktopLocalProfile | null>;
  ensureLocalProfile: (
    request?: EnsureLocalProfileRequest,
  ) => Promise<DesktopLocalProfile | null>;
  upsertTask: (task: DesktopTaskInput) => Promise<boolean>;
  removeTask: (taskId: string) => Promise<boolean>;
  listTasks: () => Promise<DesktopTaskRecord[]>;
  clearTasks: () => Promise<boolean>;
  openFileDialog: (request?: OpenFileDialogRequest) => Promise<string[]>;
  pickFileFromDialog: (
    request?: PickFileDialogRequest,
  ) => Promise<PickedFilePayload | null>;
  saveFileToDialog: (request: SaveFileDialogRequest) => Promise<boolean>;
  saveFileToPath: (
    request: SaveFileToPathRequest,
  ) => Promise<SaveFileToPathResult>;
  downloadPodcastEpisodeToPath: (
    request: DownloadPodcastEpisodeToPathRequest,
    onProgress?: (payload: PodcastDownloadProgressPayload) => void,
  ) => Promise<SaveFileToPathResult>;
  cancelPodcastEpisodeDownloadToPath: (
    request: CancelPodcastEpisodeDownloadToPathRequest,
  ) => Promise<boolean>;
  storeAudiobookDownload: (
    request: StoreDesktopAudiobookDownloadRequest,
    onProgress?: (payload: DesktopAudiobookDownloadProgressPayload) => void,
  ) => Promise<DesktopAudiobookDownloadResult>;
  cancelAudiobookDownload: (
    request: CancelDesktopAudiobookDownloadRequest,
  ) => Promise<boolean>;
  removeAudiobookDownload: (
    request: DesktopAudiobookDownloadStorageRequest,
  ) => Promise<boolean>;
  hasAudiobookDownload: (
    request: DesktopAudiobookDownloadStorageRequest,
  ) => Promise<boolean>;
  admitAudiobookDownloadOwner: (
    request: DesktopAudiobookOwnerRequest,
  ) => Promise<boolean>;
  purgeAudiobookDownloadOwner: (request: {
    ownerScope: string;
  }) => Promise<boolean>;
  revokeAudiobookDownloadOwner: (
    request: DesktopAudiobookOwnerRequest,
  ) => Promise<boolean>;
  getSettingsSnapshot: () => Promise<DesktopSettingsSnapshot | null>;
  patchSettingsSnapshot: (
    patch: DesktopSettingsPatch,
  ) => Promise<DesktopSettingsSnapshot | null>;
  /** Compatibility alias. This merges through patchSettingsSnapshot. */
  saveSettingsSnapshot: (settings: Record<string, unknown>) => Promise<boolean>;
  exportDiagnosticsBundle: () => Promise<string | null>;
  openDirectoryDialog: (
    request?: OpenDirectoryDialogRequest,
  ) => Promise<string | null>;
  readClipboardText: () => Promise<string>;
  writeClipboardText: (value: string) => Promise<boolean>;
  showNotification: (request: DesktopNotificationRequest) => Promise<boolean>;
  getSystemPath: (name: NativePathName) => Promise<string | null>;
  readTextFile: (filePath: string) => Promise<string | null>;
  readBinaryFile: (filePath: string) => Promise<ReadBinaryFilePayload | null>;
  createLocalMediaUrl: (filePath: string) => Promise<string | null>;
  createPodcastMediaUrl: (url: string) => Promise<string | null>;
  releasePodcastMediaUrl: (url: string) => Promise<void>;
  onPodcastMediaFailure: (
    listener: (payload: {
      mediaUrl: string;
      errorCode: "insecure_audio_source";
    }) => void,
  ) => () => void;
  writeTextFile: (request: WriteTextFileRequest) => Promise<boolean>;
  deletePath: (filePath: string) => Promise<boolean>;
  pathExists: (filePath: string) => Promise<boolean>;
  statPath: (filePath: string) => Promise<DesktopPathStat | null>;
  listDirectory: (directoryPath: string) => Promise<DesktopDirectoryEntry[]>;
  listDirectoryPage: (
    directoryPath: string,
    after?: string,
  ) => Promise<DesktopDirectoryPage>;
  minimizeWindow: () => Promise<boolean>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<boolean>;
  setNativeTheme: (theme: ThemePreference) => Promise<boolean>;
  getActivityCaptureEnabled: () => Promise<boolean>;
  publishActivityFrame: (frame: ActivityProducerFrameV1) => void;
  subscribeActivityCaptureEnabled: (
    listener: (enabled: boolean) => void,
  ) => () => void;
};
