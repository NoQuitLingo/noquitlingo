import type { SupportedUiLocale, UiLocalePreference } from "@noquitlingo/i18n";
import type { ActivityProducerFrameV1 } from "@noquitlingo/shared/current-activity";
import type { ThemePreference } from "@noquitlingo/shared/theme";
import type {
  NoQuitLingoDesktopApi,
  DesktopDirectoryEntry,
  DesktopDirectoryPage,
  DesktopLocalRecoveryResult,
} from "../../../desktop/src/shared/ipc";

type DialogFilter = {
  name: string;
  extensions: string[];
};

type PickFileRequest = {
  title?: string;
  filters?: DialogFilter[];
};

type OpenFileRequest = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
  multiSelections?: boolean;
};

type SaveFileRequest = {
  title?: string;
  defaultFileName?: string;
  filters?: DialogFilter[];
  blob: Blob;
};

export type SaveFileToPathResult = {
  ok: boolean;
  savedPath?: string;
  errorCode?:
    "invalid_request" | "write_failed" | "cancelled" | "insecure_audio_source";
};

export type DesktopPathStat = {
  exists: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
};

export type {
  DesktopDirectoryEntry,
  DesktopDirectoryPage,
} from "../../../desktop/src/shared/ipc";

export type DesktopTaskRecord = {
  id: string;
  title: string;
  category: "download" | "transcript";
  status: "in_progress" | "error" | "done";
  detail?: string;
  updatedAt: string;
};

export type DesktopTaskInput = Omit<DesktopTaskRecord, "updatedAt">;

export type DesktopBinaryFilePayload = {
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type DesktopSettingsSnapshot = Record<string, unknown> & {
  desktopRuntimeMode?: "unset" | "cloud" | "local-only" | "self-hosted";
  uiLocalePreference?: UiLocalePreference;
  resolvedUiLocale?: SupportedUiLocale;
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
  cloudSyncEnabled?: boolean;
  localMergeRequired?: boolean;
  dictionaryArtifactDir?: string;
  providerSettings?: DesktopProviderSettings;
  contextInspectorEnabled?: boolean;
};

export type DesktopProviderDomain =
  "ai" | "voice" | "ocr" | "transcription" | "realtime_caption";

export type DesktopProviderMode = "disabled" | "local" | "remote";

export type DesktopProviderConfig = {
  mode?: DesktopProviderMode;
  provider?: string;
  endpointUrl?: string;
  configured?: boolean;
};

export type DesktopProviderSettings = Partial<
  Record<DesktopProviderDomain, DesktopProviderConfig>
>;

export type DesktopSettingsPatch = Record<string, unknown> & {
  desktopRuntimeMode?: "unset" | "cloud" | "local-only" | "self-hosted";
  uiLocalePreference?: UiLocalePreference;
  resolvedUiLocale?: SupportedUiLocale;
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
  cloudSyncEnabled?: boolean;
  localMergeRequired?: boolean;
  dictionaryArtifactDir?: string;
  providerSettings?: DesktopProviderSettings;
  contextInspectorEnabled?: boolean;
};

export type DesktopLocalProfile = {
  localProfileId: string;
  deviceId: string;
  displayName: string;
  cloudAccountId: string | null;
  bindingState:
    "local_only" | "cloud_login_no_merge" | "merge_pending" | "merged";
  createdAt: string;
  updatedAt: string;
};

export type DesktopMergePreview = {
  canMerge: { count: number; bytes: number };
  metadataOnly: { count: number; bytes: number };
  localOnly: { count: number; bytes: number };
  optionalUpload: { count: number; bytes: number };
  pendingMutationCount: number;
  conflictCount: number;
};

export type DesktopLocalBackupPayload = {
  format: "noquitlingo.desktop-local-backup.v1";
  generatedAt: string;
  schemaVersion: number;
  includesMediaBodies: false;
  mediaPolicy: {
    defaultExportExcludesMediaBodies: true;
    mediaArchiveIsSeparateExplicitAction: true;
  };
  localProfile: DesktopLocalProfile | null;
  mergePreview: DesktopMergePreview;
  excludedMedia: {
    resourceCount: number;
    bytes: number;
    reason: string;
  };
  counts: Record<string, number>;
  data: Record<string, unknown>;
};

export type DesktopProfileStoreStatus = {
  available: boolean;
  databasePath: string;
  schemaVersion: number;
  profileCount: number;
  pendingSyncCount: number;
  lastError?: string;
};

type NativePathName =
  "home" | "downloads" | "documents" | "desktop" | "temp" | "appData";

export type DesktopApi = {
  connectedOnly?: boolean;
  updates?: NoQuitLingoDesktopApi["updates"];
  checkDesktopRelease?: NoQuitLingoDesktopApi["checkDesktopRelease"];
  bindBackend?: NoQuitLingoDesktopApi["bindBackend"];
  localDictionaries?: NoQuitLingoDesktopApi["localDictionaries"];
  mediaCache?: NoQuitLingoDesktopApi["mediaCache"];
  clientCache?: NoQuitLingoDesktopApi["clientCache"];
  localData?: NoQuitLingoDesktopApi["localData"];
  podcastTranscription?: NoQuitLingoDesktopApi["podcastTranscription"];
  platform?: string;
  retryLoad?: () => void;
  writeRendererLog?: (payload: {
    level: "log" | "warn" | "error" | "info" | "debug";
    message: string;
    data: Record<string, string | undefined>;
    category:
      | "user_input"
      | "agent_output"
      | "function_call"
      | "audio"
      | "network"
      | "lifecycle"
      | "general";
    timestamp: string;
  }) => Promise<boolean>;
  openExternal?: (url: string) => Promise<boolean>;
  openFileDialog?: (request?: OpenFileRequest) => Promise<string[]>;
  getRuntimeInfo?: () => Promise<{
    platform: string;
    appVersion: string;
    desktopRuntimeMode?: "unset" | "cloud" | "local-only" | "self-hosted";
    cloudSyncEnabled?: boolean;
    localMergeRequired?: boolean;
    recoveryFallback?: boolean;
    backendMode: string;
    backendBaseUrl: string;
    backendIsLocal: boolean;
    localContentBaseUrl?: string;
    contentRoot?: string;
    dictionaryMode: "external" | "managed" | "sidecar" | "off";
    dictionaryBaseUrl: string;
    dictionaryIsLocal: boolean;
    appUrl: string;
    logPath: string;
  }>;
  profileStoreGetStatus?: () => Promise<DesktopProfileStoreStatus>;
  createLocalRecoveryArchive?: () => Promise<DesktopLocalRecoveryResult>;
  restoreLocalRecoveryArchive?: () => Promise<DesktopLocalRecoveryResult>;
  getLocalProfile?: () => Promise<DesktopLocalProfile | null>;
  ensureLocalProfile?: (request?: {
    displayName?: string;
    bindingState?: DesktopLocalProfile["bindingState"];
  }) => Promise<DesktopLocalProfile | null>;
  upsertTask?: (task: DesktopTaskInput) => Promise<boolean>;
  removeTask?: (taskId: string) => Promise<boolean>;
  listTasks?: () => Promise<DesktopTaskRecord[]>;
  clearTasks?: () => Promise<boolean>;
  readClipboardText?: () => Promise<string>;
  writeClipboardText?: (value: string) => Promise<boolean>;
  showNotification?: (request: {
    title: string;
    body: string;
  }) => Promise<boolean>;
  setNativeTheme?: (theme: ThemePreference) => Promise<boolean>;
  openLogDir?: () => Promise<string>;
  openDirectoryDialog?: (request?: {
    title?: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  getSystemPath?: (name: NativePathName) => Promise<string | null>;
  getSettingsSnapshot?: () => Promise<DesktopSettingsSnapshot | null>;
  patchSettingsSnapshot?: (
    patch: DesktopSettingsPatch,
  ) => Promise<DesktopSettingsSnapshot | null>;
  saveSettingsSnapshot?: (
    settings: Record<string, unknown>,
  ) => Promise<boolean>;
  exportDiagnosticsBundle?: () => Promise<string | null>;
  pickFileFromDialog?: (request?: PickFileRequest) => Promise<{
    fileName: string;
    mimeType: string;
    dataBase64: string;
  } | null>;
  saveFileToDialog?: (request: {
    title?: string;
    defaultFileName?: string;
    filters?: DialogFilter[];
    dataBase64: string;
  }) => Promise<boolean>;
  saveFileToPath?: (request: {
    directoryPath: string;
    fileName: string;
    dataBase64: string;
  }) => Promise<SaveFileToPathResult>;
  downloadPodcastEpisodeToPath?: (
    request: {
      transferId: string;
      url: string;
      directoryPath: string;
      fileName: string;
      headers?: Record<string, string>;
    },
    onProgress?: (payload: {
      transferId: string;
      received: number;
      total: number;
    }) => void,
  ) => Promise<SaveFileToPathResult>;
  cancelPodcastEpisodeDownloadToPath?: (request: {
    transferId: string;
  }) => Promise<boolean>;
  storeAudiobookDownload?: NoQuitLingoDesktopApi["storeAudiobookDownload"];
  cancelAudiobookDownload?: NoQuitLingoDesktopApi["cancelAudiobookDownload"];
  removeAudiobookDownload?: NoQuitLingoDesktopApi["removeAudiobookDownload"];
  hasAudiobookDownload?: NoQuitLingoDesktopApi["hasAudiobookDownload"];
  admitAudiobookDownloadOwner?: NoQuitLingoDesktopApi["admitAudiobookDownloadOwner"];
  revokeAudiobookDownloadOwner?: NoQuitLingoDesktopApi["revokeAudiobookDownloadOwner"];
  purgeAudiobookDownloadOwner?: NoQuitLingoDesktopApi["purgeAudiobookDownloadOwner"];
  readTextFile?: (filePath: string) => Promise<string | null>;
  readBinaryFile?: (
    filePath: string,
  ) => Promise<DesktopBinaryFilePayload | null>;
  createLocalMediaUrl?: (filePath: string) => Promise<string | null>;
  createPodcastMediaUrl?: (url: string) => Promise<string | null>;
  releasePodcastMediaUrl?: (url: string) => Promise<void>;
  onPodcastMediaFailure?: NoQuitLingoDesktopApi["onPodcastMediaFailure"];
  writeTextFile?: (request: {
    filePath: string;
    content: string;
  }) => Promise<boolean>;
  deletePath?: (filePath: string) => Promise<boolean>;
  pathExists?: (filePath: string) => Promise<boolean>;
  statPath?: (filePath: string) => Promise<DesktopPathStat | null>;
  listDirectory?: (directoryPath: string) => Promise<DesktopDirectoryEntry[]>;
  listDirectoryPage?: NoQuitLingoDesktopApi["listDirectoryPage"];
  minimizeWindow?: () => Promise<boolean>;
  toggleMaximizeWindow?: () => Promise<boolean>;
  closeWindow?: () => Promise<boolean>;
  getActivityCaptureEnabled?: () => Promise<boolean>;
  publishActivityFrame?: (frame: ActivityProducerFrameV1) => void;
  subscribeActivityCaptureEnabled?: (
    listener: (enabled: boolean) => void,
  ) => () => void;
};

function getDesktopApi() {
  if (typeof window === "undefined") {
    return null;
  }
  return window.noQuitLingoDesktop ?? null;
}

function base64ToFile(
  dataBase64: string,
  fileName: string,
  mimeType: string,
): File {
  const raw = atob(dataBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return new File([bytes], fileName, {
    type: mimeType || "application/octet-stream",
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function isDesktopRuntime(): boolean {
  return Boolean(getDesktopApi());
}

export function getDesktopPodcastTranscription() {
  return getDesktopApi()?.podcastTranscription;
}

export function getDesktopReleaseCheck() {
  return getDesktopApi()?.checkDesktopRelease;
}

export function getDesktopUpdates() {
  return getDesktopApi()?.updates;
}

export function getDesktopClientCache():
  NoQuitLingoDesktopApi["clientCache"] | undefined {
  return getDesktopApi()?.clientCache;
}

export function getDesktopMediaCache():
  NoQuitLingoDesktopApi["mediaCache"] | undefined {
  return getDesktopApi()?.mediaCache;
}

export async function getDesktopRuntimeInfo() {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getRuntimeInfo) {
    return null;
  }
  return desktopApi.getRuntimeInfo();
}

export async function getDesktopProfileStoreStatus(): Promise<DesktopProfileStoreStatus | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.profileStoreGetStatus) {
    return null;
  }
  return desktopApi.profileStoreGetStatus();
}

export async function getDesktopLocalProfile(): Promise<DesktopLocalProfile | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getLocalProfile) {
    return null;
  }
  return desktopApi.getLocalProfile();
}

export async function createDesktopLocalRecoveryArchive(): Promise<DesktopLocalRecoveryResult> {
  const api = getDesktopApi();
  return api?.createLocalRecoveryArchive
    ? api.createLocalRecoveryArchive()
    : { status: "failed", reason: "unavailable" };
}

export async function restoreDesktopLocalRecoveryArchive(): Promise<DesktopLocalRecoveryResult> {
  const api = getDesktopApi();
  return api?.restoreLocalRecoveryArchive
    ? api.restoreLocalRecoveryArchive()
    : { status: "failed", reason: "unavailable" };
}

export async function ensureDesktopLocalProfile(request?: {
  displayName?: string;
  bindingState?: DesktopLocalProfile["bindingState"];
}): Promise<DesktopLocalProfile | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.ensureLocalProfile) {
    return null;
  }
  return desktopApi.ensureLocalProfile(request);
}

export async function upsertDesktopTask(
  task: DesktopTaskInput,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.upsertTask) {
    return false;
  }
  return desktopApi.upsertTask(task);
}

export async function removeDesktopTask(taskId: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.removeTask) {
    return false;
  }
  return desktopApi.removeTask(taskId);
}

export async function listDesktopTasks(): Promise<DesktopTaskRecord[]> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.listTasks) {
    return [];
  }
  return desktopApi.listTasks();
}

export async function clearDesktopTasks(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.clearTasks) {
    return false;
  }
  return desktopApi.clearTasks();
}

export async function showDesktopNotification(
  title: string,
  body: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.showNotification) {
    return false;
  }
  return desktopApi.showNotification({ title, body });
}

export async function openDesktopLogDirectory(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.openLogDir) {
    return false;
  }
  const result = await desktopApi.openLogDir();
  return result === "";
}

export async function writeDesktopClipboardText(
  value: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.writeClipboardText) {
    return false;
  }
  return desktopApi.writeClipboardText(value);
}

export async function pickDesktopDirectory(
  title: string,
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.openDirectoryDialog) {
    return null;
  }

  return desktopApi.openDirectoryDialog({ title });
}

export async function getDesktopSystemPath(
  name: NativePathName,
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getSystemPath) {
    return null;
  }
  return desktopApi.getSystemPath(name);
}

export async function loadDesktopSettingsSnapshot(): Promise<DesktopSettingsSnapshot | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getSettingsSnapshot) {
    return null;
  }
  const snapshot = await desktopApi.getSettingsSnapshot();
  return snapshot as DesktopSettingsSnapshot | null;
}

export async function patchDesktopSettingsSnapshot(
  patch: DesktopSettingsPatch,
): Promise<DesktopSettingsSnapshot | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.patchSettingsSnapshot) {
    return null;
  }
  return desktopApi.patchSettingsSnapshot(patch);
}

/** @deprecated Use patchDesktopSettingsSnapshot for all renderer writes. */
export async function saveDesktopSettingsSnapshot(
  settings: Record<string, unknown>,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (desktopApi?.patchSettingsSnapshot) {
    return Boolean(await desktopApi.patchSettingsSnapshot(settings));
  }
  if (!desktopApi?.saveSettingsSnapshot) {
    return false;
  }
  return desktopApi.saveSettingsSnapshot(settings);
}

export async function exportDesktopDiagnosticsBundle(): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.exportDiagnosticsBundle) {
    return null;
  }
  return desktopApi.exportDiagnosticsBundle();
}

export async function pickFileFromDesktopDialog(
  request: PickFileRequest,
): Promise<File | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.pickFileFromDialog) {
    return null;
  }

  const picked = await desktopApi.pickFileFromDialog(request);
  if (!picked) {
    return null;
  }

  return base64ToFile(picked.dataBase64, picked.fileName, picked.mimeType);
}

export async function saveBlobWithDesktopDialog(
  request: SaveFileRequest,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.saveFileToDialog) {
    return false;
  }

  const bytes = new Uint8Array(await request.blob.arrayBuffer());
  const dataBase64 = bytesToBase64(bytes);

  return desktopApi.saveFileToDialog({
    title: request.title,
    defaultFileName: request.defaultFileName,
    filters: request.filters,
    dataBase64,
  });
}

export async function saveBlobToDesktopPath(
  directoryPath: string,
  fileName: string,
  blob: Blob,
): Promise<SaveFileToPathResult> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.saveFileToPath) {
    return {
      ok: false,
      errorCode: "write_failed",
    };
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const dataBase64 = bytesToBase64(bytes);
  return desktopApi.saveFileToPath({ directoryPath, fileName, dataBase64 });
}

export async function downloadPodcastEpisodeToDesktopPath(
  request: {
    transferId: string;
    url: string;
    directoryPath: string;
    fileName: string;
    headers?: Record<string, string>;
  },
  onProgress?: (received: number, total: number) => void,
  signal?: AbortSignal,
): Promise<SaveFileToPathResult> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.downloadPodcastEpisodeToPath) {
    return {
      ok: false,
      errorCode: "write_failed",
    };
  }

  const abortDownload = () => {
    void desktopApi.cancelPodcastEpisodeDownloadToPath?.({
      transferId: request.transferId,
    });
  };

  if (signal?.aborted) {
    abortDownload();
    return {
      ok: false,
      errorCode: "cancelled",
    };
  }

  signal?.addEventListener("abort", abortDownload, { once: true });
  try {
    return await desktopApi.downloadPodcastEpisodeToPath(request, (payload) => {
      onProgress?.(payload.received, payload.total);
    });
  } finally {
    signal?.removeEventListener("abort", abortDownload);
  }
}

export async function cancelPodcastEpisodeDownloadToDesktopPath(
  transferId: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.cancelPodcastEpisodeDownloadToPath) {
    return false;
  }
  return desktopApi.cancelPodcastEpisodeDownloadToPath({ transferId });
}

export async function readDesktopTextFile(
  filePath: string,
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.readTextFile) {
    return null;
  }
  return desktopApi.readTextFile(filePath);
}

export async function readDesktopBinaryFile(
  filePath: string,
): Promise<DesktopBinaryFilePayload | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.readBinaryFile) {
    return null;
  }
  return desktopApi.readBinaryFile(filePath);
}

export async function createDesktopPodcastMediaUrl(
  url: string,
): Promise<string | null> {
  return (await getDesktopApi()?.createPodcastMediaUrl?.(url)) ?? null;
}

export function onDesktopPodcastMediaFailure(
  listener: Parameters<NoQuitLingoDesktopApi["onPodcastMediaFailure"]>[0],
): () => void {
  return getDesktopApi()?.onPodcastMediaFailure?.(listener) ?? (() => {});
}

export async function releaseDesktopPodcastMediaUrl(
  url: string,
): Promise<void> {
  await getDesktopApi()?.releasePodcastMediaUrl?.(url);
}

export async function createDesktopLocalMediaUrl(
  filePath: string,
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.createLocalMediaUrl) {
    return null;
  }
  return desktopApi.createLocalMediaUrl(filePath);
}

export async function writeDesktopTextFile(
  filePath: string,
  content: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.writeTextFile) {
    return false;
  }
  return desktopApi.writeTextFile({ filePath, content });
}

export async function deleteDesktopPath(filePath: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.deletePath) {
    return false;
  }
  return desktopApi.deletePath(filePath);
}

export async function desktopPathExists(filePath: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.pathExists) {
    return false;
  }
  return desktopApi.pathExists(filePath);
}

export async function statDesktopPath(
  filePath: string,
): Promise<DesktopPathStat | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.statPath) {
    return null;
  }
  return desktopApi.statPath(filePath);
}

export async function listDesktopDirectory(
  directoryPath: string,
): Promise<DesktopDirectoryEntry[]> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.listDirectory) {
    return [];
  }
  return desktopApi.listDirectory(directoryPath);
}

export async function listDesktopDirectoryPage(
  directoryPath: string,
  after?: string,
): Promise<DesktopDirectoryPage> {
  const unavailable: DesktopDirectoryPage = {
    status: "unavailable",
    entries: [],
    nextCursor: null,
  };
  const desktopApi = getDesktopApi();
  if (!desktopApi?.listDirectoryPage) return unavailable;
  try {
    const result = await desktopApi.listDirectoryPage(directoryPath, after);
    if (
      !result ||
      typeof result !== "object" ||
      !Array.isArray(result.entries) ||
      result.entries.length > 2000 ||
      !result.entries.every(
        (entry: DesktopDirectoryEntry) =>
          entry &&
          typeof entry.name === "string" &&
          entry.name.length > 0 &&
          entry.name.length <= 255 &&
          entry.name !== "." &&
          entry.name !== ".." &&
          !/[\\/\0]/.test(entry.name) &&
          typeof entry.path === "string" &&
          entry.path.length > 0 &&
          typeof entry.isDirectory === "boolean" &&
          Number.isSafeInteger(entry.size) &&
          entry.size >= 0 &&
          Number.isFinite(entry.mtimeMs),
      ) ||
      !(
        (result.status === "complete" && result.nextCursor === null) ||
        (result.status === "unavailable" &&
          result.nextCursor === null &&
          result.entries.length === 0) ||
        (result.status === "partial" &&
          typeof result.nextCursor === "string" &&
          result.nextCursor.length > 0 &&
          result.nextCursor.length <= 255 &&
          result.nextCursor !== "." &&
          result.nextCursor !== ".." &&
          !/[\\/\0]/.test(result.nextCursor))
      )
    )
      return unavailable;
    return result as DesktopDirectoryPage;
  } catch {
    return unavailable;
  }
}
