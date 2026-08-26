export const IPC_CHANNELS = {
  retryLoad: "desktop:retry-load",
  writeRendererLog: "desktop:renderer-log",
  openLogDir: "desktop:open-log-dir",
  openExternal: "desktop:open-external",
  getRuntimeInfo: "desktop:get-runtime-info",
  profileStoreGetStatus: "desktop:profile-store:get-status",
  localProfileGet: "desktop:local-profile:get",
  localProfileEnsure: "desktop:local-profile:ensure",
  upsertTask: "desktop:task-upsert",
  removeTask: "desktop:task-remove",
  listTasks: "desktop:task-list",
  clearTasks: "desktop:task-clear",
  openFileDialog: "desktop:open-file-dialog",
  pickFileFromDialog: "desktop:pick-file-from-dialog",
  saveFileToDialog: "desktop:save-file-to-dialog",
  saveFileToPath: "desktop:save-file-to-path",
  downloadPodcastEpisodeToPath: "desktop:podcast-download-to-path",
  cancelPodcastEpisodeDownloadToPath: "desktop:podcast-download-cancel",
  podcastDownloadProgress: "desktop:podcast-download-progress",
  getSettingsSnapshot: "desktop:get-settings-snapshot",
  patchSettingsSnapshot: "desktop:patch-settings-snapshot",
  saveSettingsSnapshot: "desktop:save-settings-snapshot",
  exportDiagnosticsBundle: "desktop:export-diagnostics-bundle",
  openDirectoryDialog: "desktop:open-directory-dialog",
  readClipboardText: "desktop:read-clipboard-text",
  writeClipboardText: "desktop:write-clipboard-text",
  showNotification: "desktop:show-notification",
  getSystemPath: "desktop:get-system-path",
  readTextFile: "desktop:read-text-file",
  readBinaryFile: "desktop:read-binary-file",
  createLocalMediaUrl: "desktop:create-local-media-url",
  writeTextFile: "desktop:write-text-file",
  deletePath: "desktop:delete-path",
  pathExists: "desktop:path-exists",
  statPath: "desktop:stat-path",
  listDirectory: "desktop:list-directory",
  windowMinimize: "desktop:window-minimize",
  windowToggleMaximize: "desktop:window-toggle-maximize",
  windowClose: "desktop:window-close",
} as const;

export type DesktopRendererLogLevel =
  | "log"
  | "warn"
  | "error"
  | "info"
  | "debug";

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
  | "unset"
  | "cloud"
  | "local-only"
  | "self-hosted";

export type DesktopProviderDomain =
  | "ai"
  | "voice"
  | "ocr"
  | "transcription"
  | "realtime_caption";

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
  desktopRuntimeMode?: DesktopRuntimeMode;
  backendBaseUrl?: string;
  backendOverrideEnabled?: boolean;
  cloudSyncEnabled?: boolean;
  localMergeRequired?: boolean;
  dictionaryArtifactDir?: string;
  providerSettings?: DesktopProviderSettingsPatch;
};

export type DesktopSettingsSnapshot = Record<string, unknown> & {
  desktopRuntimeMode: DesktopRuntimeMode;
  backendBaseUrl: string;
  backendOverrideEnabled?: boolean;
  cloudSyncEnabled: boolean;
  localMergeRequired: boolean;
  dictionaryArtifactDir?: string;
  providerSettings?: DesktopProviderSettings;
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
  | "local_only"
  | "cloud_login_no_merge"
  | "merge_pending"
  | "merged";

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
  | "home"
  | "downloads"
  | "documents"
  | "desktop"
  | "temp"
  | "appData";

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

export type SaveFileToPathResult = {
  ok: boolean;
  savedPath?: string;
  errorCode?: "invalid_request" | "write_failed";
  errorMessage?: string;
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

export type LumoraDesktopApi = {
  platform: NodeJS.Platform;
  retryLoad: () => void;
  writeRendererLog: (payload: DesktopRendererLogPayload) => Promise<boolean>;
  openLogDir: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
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
  writeTextFile: (request: WriteTextFileRequest) => Promise<boolean>;
  deletePath: (filePath: string) => Promise<boolean>;
  pathExists: (filePath: string) => Promise<boolean>;
  statPath: (filePath: string) => Promise<DesktopPathStat | null>;
  listDirectory: (directoryPath: string) => Promise<DesktopDirectoryEntry[]>;
  minimizeWindow: () => Promise<boolean>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<boolean>;
};
