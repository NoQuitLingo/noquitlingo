import {
  Notification,
  dialog,
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  session,
  nativeImage,
  nativeTheme,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import {
  appendFile as appendFileAsync,
  mkdir as mkdirAsync,
  rename as renameAsync,
  rm as rmAsync,
  stat as statAsync,
} from "node:fs/promises";
import { dirname, join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IPC_CHANNELS,
  type DesktopRendererLogPayload,
  type DesktopNotificationRequest,
  type DesktopSettingsSnapshot,
  type RuntimeInfo,
} from "../shared/ipc";
import {
  getDesktopProfileStorePath,
  getDesktopLocalBackendDatabasePath,
  getDesktopLocalDictionaryArtifactsPath,
  getDesktopLogBackupPath,
  getDesktopLogDir,
  getDesktopLogPath,
  getDesktopSettingsPath,
  getDesktopTasksPath,
  resolveDesktopIconPath,
  resolvePreloadPath,
} from "./paths";
import { isDesktopPathAllowed, normalizeFsPath } from "./pathSecurity";
import { setLinuxAutoLaunch } from "./linuxAutoLaunch";
import { applyDesktopRendererPolish } from "./rendererPolish";
import {
  applyNativeRoundedShape,
  getDesktopWindowStyleOptions,
} from "./windowFrame";
import { registerFileSystemIpcHandlers } from "./fileSystemIpc";
import {
  PODCAST_MEDIA_SCHEME,
  PodcastMediaTransport,
  registerPodcastMediaIpc,
} from "./podcastMediaProtocol";
import {
  registerLocalDictionaryIpc,
  DICTIONARY_PROTOCOL_SCHEME,
} from "./localDictionaries/ipc";
import {
  dictionaryRuntimeEnabled,
  localDictionariesEnabled,
} from "./localDictionaries/runtimeGate";
let localDictionaryCatalog:
  ReturnType<typeof registerLocalDictionaryIpc> | undefined;
import {
  createDesktopClientCacheStore,
  type DesktopClientCacheStore,
} from "./clientCacheStore";
import { registerClientCacheIpcHandlers } from "./clientCacheIpc";
import {
  createDesktopLocalDataStore,
  type DesktopLocalDataStore,
} from "./localDataStore";
import { registerLocalDataIpcHandlers } from "./localDataIpc";
import { registerComicOcr } from "./comicOcr/ipc";
import { resolveComicHelper } from "./comicOcr/engine";
import { registerPodcastTranscription } from "./podcastTranscription/ipc";
import { resolvePodcastTranscriberDirectory } from "./podcastTranscription/engine";
import { createDesktopMediaCacheStore } from "./mediaCacheStore";
import { registerMediaCacheIpcHandlers } from "./mediaCacheIpc";
import {
  cachedCoverUrl,
  CACHED_COVER_PROTOCOL_SCHEME,
  respondWithCachedCover,
} from "./mediaCacheProtocol";
import { createDesktopAutoUpdater } from "./autoUpdater";
import type { DesktopHandoff } from "./desktopInstaller";
import { setupApplicationMenu as setupDesktopApplicationMenu } from "./applicationMenu";
import { createTrayManager } from "./trayManager";
import { createDesktopActivityHub } from "./activityHub";
import { createContextInspectorWindowController } from "./contextInspectorWindow";
import { registerActivityIpcHandlers } from "./activityIpcHandlers";
import { createDesktopTaskStore } from "./desktopTaskStore";
import {
  DESKTOP_PROTOCOL,
  createDeepLinkDispatcher,
  findDeepLinkFromArgs,
  handleDeepLink,
  registerProtocolClient,
  revealWindow,
} from "./deepLinkProtocol";
import {
  createManagedBackendController,
  normalizeContentDownloadDirFromSettings,
  type StartupIssue,
} from "./managedBackend";
import { buildManagedBackendContentEnv } from "./managedBackendEnv";
import { buildManagedDictionaryEnv } from "./managedDictionaryEnv";
import { createManagedDictionaryServiceController } from "./managedDictionaryService";
import {
  resolveLocalRecoveryCommand,
  runLocalRecoveryCommand,
  beginLocalRecoveryInstallation,
  quarantineLocalReadCaches,
} from "./localRecoveryCommand";
import { createLocalRecoveryController } from "./localRecoveryController";
import { BACKEND_SCHEME, createBackendTransport } from "./backendTransport";
import { PACKAGED_WEB_ORIGIN, startPackagedWeb } from "./packagedWeb";
import { createCacheScope } from "@noquitlingo/shared/client-cache";
import {
  createDesktopSettingsStore,
  normalizeDictionaryArtifactDirFromSettings,
  readDesktopSettingsSnapshotFromPath,
  type DesktopSettingsStore,
} from "./desktopSettings";
import {
  getDesktopLocaleResolution,
  initializeDesktopI18n,
  synchronizeDesktopI18n,
  translateDesktopMessage,
} from "./i18n";
import { resolveUiLocale } from "@noquitlingo/i18n";
import {
  createDesktopProfileStore,
  type DesktopProfileStore,
} from "./desktopProfileStore";
import {
  registerLocalMediaProtocolHandler,
  registerLocalMediaProtocolScheme,
} from "./localMediaProtocol";
import {
  registerAudiobookDownloadIpcHandlers,
  registerAudiobookDownloadProtocolHandler,
} from "./audiobookDownloadIpc";

// Enforce sandboxing for every renderer, including future BrowserWindows that
// might otherwise omit webPreferences.sandbox. A process-level --no-sandbox
// switch still overrides Chromium's OS sandbox and remains testing-only.
app.enableSandbox();
if (process.platform === "win32") {
  app.setAppUserModelId("com.noquitlingo.desktop");
}

const DEV_URL = "http://127.0.0.1:5173";
const PROD_URL = "http://127.0.0.1:8000";
const connectedOnly = app.isPackaged && process.platform === "win32";
let packagedWeb: Awaited<ReturnType<typeof startPackagedWeb>> | undefined;

let mainWindow: BrowserWindow | null = null;
let smokeExitScheduled = false;
let isQuitting = false;
let shutdownComplete = false;
let shutdownInProgress = false;
let ownersClosing = false;
let localRecoveryInstalling = false;
let logWriteChain: Promise<void> = Promise.resolve();
let logWriteCount = 0;
let desktopProfileStore: DesktopProfileStore | null = null;
let desktopClientCacheStore: Promise<DesktopClientCacheStore> | null = null;
let desktopLocalDataStore: Promise<DesktopLocalDataStore> | null = null;
let desktopMediaCacheStore: ReturnType<
  typeof createDesktopMediaCacheStore
> | null = null;
let desktopSettingsStore: DesktopSettingsStore | null = null;
let activityHubTickTimer: ReturnType<typeof setInterval> | null = null;
let activityCaptureEnabled = false;
let refreshApplicationMenu = (): void => {};
let refreshTrayMenu = (): void => {};

const LINUX_SANDBOX_RUNTIME_REPORT_FILE = "linux-sandbox-runtime-report.json";
const LINUX_SANDBOX_NAMESPACE_NAMES = [
  "user",
  "pid",
  "mnt",
  "net",
  "ipc",
  "uts",
  "cgroup",
] as const;

const LOG_ROTATION_MAX_BYTES = 5 * 1024 * 1024;
const LOG_ROTATION_CHECK_INTERVAL = 200;
const DIAGNOSTICS_SAFE_IPC_CHANNELS = new Set<string>([
  IPC_CHANNELS.exportDiagnosticsBundle,
  IPC_CHANNELS.openLogDir,
  IPC_CHANNELS.retryLoad,
  IPC_CHANNELS.windowMinimize,
  IPC_CHANNELS.windowToggleMaximize,
  IPC_CHANNELS.windowClose,
  IPC_CHANNELS.restoreLocalRecoveryArchive,
]);
const appDataDirOverride = process.env.NOQUITLINGO_DESKTOP_APP_DATA_DIR?.trim();
if (appDataDirOverride) {
  mkdirSync(appDataDirOverride, { recursive: true });
  app.setPath("appData", appDataDirOverride);
}
const userDataDirOverride =
  process.env.NOQUITLINGO_DESKTOP_USER_DATA_DIR?.trim();
if (userDataDirOverride) {
  app.setPath("userData", userDataDirOverride);
  app.setPath("sessionData", join(userDataDirOverride, "session"));
}
if (parseBool(process.env.NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION)) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
}
registerLocalMediaProtocolScheme([
  DICTIONARY_PROTOCOL_SCHEME,
  {
    scheme: BACKEND_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      corsEnabled: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
  {
    scheme: PODCAST_MEDIA_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      corsEnabled: true,
      stream: true,
      supportFetchAPI: true,
    },
  },
]);

const desktopTaskStore = createDesktopTaskStore({
  getUserDataPath: () => app.getPath("userData"),
  getDesktopTasksPath,
  logDesktop,
});

const managedBackendController = createManagedBackendController({
  isPackaged: app.isPackaged,
  connectedOnly,
  logDesktop,
  getManagedBackendEnv,
});

const managedDictionaryServiceController =
  createManagedDictionaryServiceController({
    isPackaged: app.isPackaged,
    connectedOnly,
    logDesktop,
    getManagedDictionaryEnv,
  });

const desktopActivityHub = createDesktopActivityHub();
const contextInspectorController = createContextInspectorWindowController({
  getMainWindow: () => mainWindow,
  getState: () => desktopActivityHub.getState(),
  subscribeState: desktopActivityHub.subscribe,
  getUiLocale: () => getDesktopLocaleResolution().locale,
  logDesktop,
});

function getConfiguredExternalOrigins(): Set<string> | null {
  const raw = process.env.NOQUITLINGO_DESKTOP_EXTERNAL_ORIGINS;
  if (!raw || !raw.trim()) {
    return null;
  }

  const allowed = new Set<string>();
  for (const piece of raw.split(",")) {
    const value = piece.trim();
    if (!value) {
      continue;
    }

    try {
      allowed.add(new URL(value).origin);
    } catch {
      // Ignore invalid allowlist entries.
    }
  }

  return allowed.size > 0 ? allowed : null;
}

function loadDesktopIcon(fileName: string) {
  const iconPath = resolveDesktopIconPath(fileName);
  if (!iconPath) {
    return null;
  }

  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    return null;
  }
  return icon;
}

function resolveMainWindowIconPath(): string | undefined {
  const preferredFileNames =
    process.platform === "win32"
      ? ["app-icon.ico", "app-icon.png", "app-icon.svg"]
      : ["app-icon.png", "app-icon.svg"];

  for (const fileName of preferredFileNames) {
    const iconPath = resolveDesktopIconPath(fileName);
    if (iconPath) {
      return iconPath;
    }
  }

  return undefined;
}

function runtimeSettings(
  snapshot: DesktopSettingsSnapshot,
): DesktopSettingsSnapshot {
  if (!connectedOnly || snapshot.desktopRuntimeMode !== "local-only")
    return snapshot;
  // Never reinterpret local data as a server account or rewrite its profile.
  return {
    ...snapshot,
    desktopRuntimeMode: "unset",
    backendOverrideEnabled: false,
    backendBaseUrl: "",
    cloudSyncEnabled: false,
    localMergeRequired: false,
  };
}

function readDesktopSettingsSnapshot() {
  return runtimeSettings(
    desktopSettingsStore?.readSettingsSnapshot() ??
      readDesktopSettingsSnapshotFromPath(getDesktopSettingsPath(), logDesktop),
  );
}

function getDesktopSettingsStore(): DesktopSettingsStore {
  if (!desktopSettingsStore) {
    desktopSettingsStore = createDesktopSettingsStore({
      settingsPath: getDesktopSettingsPath(),
      getPreferredSystemLanguages: () => app.getPreferredSystemLanguages(),
      logDesktop,
      onDidCommit: async (previousSettings, nextSettings) => {
        if (
          previousSettings.desktopRuntimeMode !==
            nextSettings.desktopRuntimeMode ||
          previousSettings.backendOverrideEnabled !==
            nextSettings.backendOverrideEnabled ||
          previousSettings.backendBaseUrl !== nextSettings.backendBaseUrl
        )
          desktopAutoUpdater.disconnect();
        try {
          await applyManagedBackendSettingsChange(
            previousSettings,
            nextSettings,
          );
          deepLinks.flush();
        } catch (error) {
          logDesktop(
            `Desktop settings were committed, but managed services could not apply them: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (
          previousSettings.uiLocalePreference !==
            nextSettings.uiLocalePreference ||
          previousSettings.resolvedUiLocale !== nextSettings.resolvedUiLocale
        ) {
          await synchronizeDesktopI18n({
            preference: nextSettings.uiLocalePreference,
            preferredLanguages: app.getPreferredSystemLanguages(),
          });
          desktopActivityHub.tick();
          refreshApplicationMenu();
          refreshTrayMenu();
        }
        if (
          previousSettings.contextInspectorEnabled !==
          nextSettings.contextInspectorEnabled
        ) {
          syncContextInspectorRuntime();
          refreshTrayMenu();
        }
      },
    });
  }
  return desktopSettingsStore;
}

function getDesktopProfileStore(): DesktopProfileStore {
  if (connectedOnly) throw new Error("Local profiles are unavailable");
  if (localRecoveryInstalling || ownersClosing)
    throw new Error("recovery.owner_closed");
  if (!desktopProfileStore) {
    desktopProfileStore = createDesktopProfileStore({
      databasePath: getDesktopProfileStorePath(),
      logDesktop,
    });
  }
  return desktopProfileStore;
}

function getManagedBackendEnv(): NodeJS.ProcessEnv {
  const snapshot = readDesktopSettingsSnapshot();
  const contentDownloadDir = normalizeContentDownloadDirFromSettings(snapshot);
  const localBackendDatabasePath = getDesktopLocalBackendDatabasePath();
  if (snapshot.desktopRuntimeMode === "local-only") {
    mkdirSync(dirname(localBackendDatabasePath), { recursive: true });
  }
  const env = buildManagedBackendContentEnv(
    process.env,
    contentDownloadDir,
    resolveBundledComicArchiveToolPath(),
    {
      desktopRuntimeMode: snapshot.desktopRuntimeMode,
      localDatabasePath: localBackendDatabasePath,
      providerSettings: snapshot.providerSettings,
      network: snapshot.network,
    },
  );
  if (snapshot.desktopRuntimeMode === "local-only") {
    const profile = getDesktopProfileStore().ensureLocalProfile();
    env.NOQUITLINGO_LOCAL_PROFILE_ID = profile.localProfileId;
  }
  env.DICTIONARY_QUERY_MODE = "remote";
  env.DICTIONARY_SERVICE_MANAGED = "false";
  env.DICTIONARY_SERVICE_BASE_URL =
    managedDictionaryServiceController.getDictionaryBaseUrl();
  return env;
}

function resolveBundledComicArchiveToolPath(): string {
  const archiveToolsRoot = join(process.resourcesPath, "archive-tools");
  const candidates =
    process.platform === "win32"
      ? [join(archiveToolsRoot, "7z.exe"), join(archiveToolsRoot, "7za.exe")]
      : [
          join(archiveToolsRoot, "7zz"),
          join(archiveToolsRoot, "7z"),
          join(archiveToolsRoot, "7za"),
        ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return "";
}

function getManagedDictionaryEnv(): NodeJS.ProcessEnv {
  const snapshot = readDesktopSettingsSnapshot();
  const contentDownloadDir = normalizeContentDownloadDirFromSettings(snapshot);
  const configuredArtifactDir =
    normalizeDictionaryArtifactDirFromSettings(snapshot);
  const localOnlyDefaultArtifactDir =
    snapshot.desktopRuntimeMode === "local-only"
      ? getDesktopLocalDictionaryArtifactsPath()
      : "";
  const dictionaryArtifactDir =
    configuredArtifactDir || localOnlyDefaultArtifactDir;
  const allowedRoots = new Set<string>();
  let localImportOutputRoot = "";
  let localImportWorkDir = "";

  for (const name of ["downloads", "documents", "desktop", "temp"] as const) {
    try {
      const root = app.getPath(name);
      if (root) {
        allowedRoots.add(root);
      }
    } catch {
      // Ignore unavailable native roots.
    }
  }

  try {
    const userDataRoot = app.getPath("userData");
    if (userDataRoot) {
      allowedRoots.add(userDataRoot);
      localImportOutputRoot = join(
        userDataRoot,
        "dictionary-local-import-artifacts",
      );
      localImportWorkDir = join(userDataRoot, "dictionary-local-imports");
    }
  } catch {
    // Ignore unavailable userData roots.
  }

  if (contentDownloadDir && isDesktopPathAllowed(contentDownloadDir)) {
    allowedRoots.add(contentDownloadDir);
  }

  return buildManagedDictionaryEnv(process.env, {
    dictionaryArtifactDir,
    localImportOutputRoot,
    localImportWorkDir,
    localImportAllowedRoots: Array.from(allowedRoots),
    enableLocalImport: true,
  });
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
}

function getContextInspectorEnvOverride(): boolean | undefined {
  const value = process.env.NOQUITLINGO_DESKTOP_CONTEXT_INSPECTOR;
  return value === undefined ? undefined : parseBool(value);
}

function isContextInspectorFeatureAvailable(): boolean {
  return !app.isPackaged || getContextInspectorEnvOverride() !== undefined;
}

function resolveContextInspectorEnabled(): boolean {
  const override = getContextInspectorEnvOverride();
  if (override !== undefined) return override;
  if (!isContextInspectorFeatureAvailable()) return false;
  return readDesktopSettingsSnapshot().contextInspectorEnabled === true;
}

function notifyActivityCaptureEnabled(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(
    IPC_CHANNELS.activityCaptureEnabledChanged,
    activityCaptureEnabled,
  );
}

function syncContextInspectorRuntime(): void {
  const enabled = !ownersClosing && resolveContextInspectorEnabled();
  activityCaptureEnabled = enabled;
  if (enabled && mainWindow && !mainWindow.isDestroyed()) {
    contextInspectorController.create();
    if (!activityHubTickTimer) {
      activityHubTickTimer = setInterval(
        () => desktopActivityHub.tick(),
        1_000,
      );
    }
  } else {
    contextInspectorController.destroy();
    desktopActivityHub.reset();
    if (activityHubTickTimer) {
      clearInterval(activityHubTickTimer);
      activityHubTickTimer = null;
    }
  }
  notifyActivityCaptureEnabled();
}

async function setContextInspectorEnabled(enabled: boolean): Promise<void> {
  if (isQuitting || getContextInspectorEnvOverride() !== undefined) return;
  await getDesktopSettingsStore().patchSettingsSnapshot({
    contextInspectorEnabled: enabled,
  });
}

async function showContextInspector(): Promise<boolean> {
  if (isQuitting || !isContextInspectorFeatureAvailable()) return false;
  if (!resolveContextInspectorEnabled()) {
    if (getContextInspectorEnvOverride() !== undefined) return false;
    await setContextInspectorEnabled(true);
  }
  if (!resolveContextInspectorEnabled()) return false;
  contextInspectorController.show();
  return true;
}

async function closeContextInspector(): Promise<void> {
  const override = getContextInspectorEnvOverride();
  if (override !== undefined) {
    if (override) contextInspectorController.hide();
    refreshTrayMenu();
    return;
  }
  await setContextInspectorEnabled(false);
}

function shouldEnableTray(): boolean {
  if (
    !Object.prototype.hasOwnProperty.call(
      process.env,
      "NOQUITLINGO_DESKTOP_TRAY",
    )
  ) {
    return true;
  }
  return parseBool(process.env.NOQUITLINGO_DESKTOP_TRAY);
}

function applyAutoLaunchSetting(): void {
  const setting = process.env.NOQUITLINGO_DESKTOP_AUTO_LAUNCH;
  if (!setting) return;

  const openAtLogin = parseBool(setting);
  try {
    if (process.platform === "linux" && app.isPackaged) {
      setLinuxAutoLaunch(app.getPath("appData"), process.execPath, openAtLogin);
    } else if (process.platform === "win32" || process.platform === "darwin") {
      app.setLoginItemSettings({ openAtLogin });
    } else {
      return;
    }
    logDesktop(`Auto-launch setting applied: ${openAtLogin}`);
  } catch {
    logDesktop("Could not change launch at login.");
  }
}

function logDesktop(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);

  logWriteChain = logWriteChain
    .then(async () => {
      const logDir = getDesktopLogDir();
      await mkdirAsync(logDir, { recursive: true });
      logWriteCount += 1;
      if (logWriteCount % LOG_ROTATION_CHECK_INTERVAL === 0) {
        try {
          const logPath = getDesktopLogPath();
          const logStats = await statAsync(logPath);
          if (logStats.size >= LOG_ROTATION_MAX_BYTES) {
            await rmAsync(getDesktopLogBackupPath(), { force: true });
            await renameAsync(logPath, getDesktopLogBackupPath());
          }
        } catch {
          // Ignore rotation failures.
        }
      }
      await appendFileAsync(getDesktopLogPath(), `${line}\n`, "utf8");
    })
    .catch(() => {
      // Ignore file logging failures.
    });
}

const ALLOWED_RENDERER_LOG_MESSAGES = new Set([
  "client.action_failure",
  "client.build_error",
  "client.log_bridge_initialized",
  "client.unhandled_error",
  "client.unhandled_rejection",
]);
const ALLOWED_RENDERER_LOG_DATA_KEYS = new Set([
  "operation",
  "severity",
  "failureCategory",
  "status",
  "code",
  "errorName",
  "supportCode",
]);
const UNSAFE_RENDERER_LOG_VALUE =
  /https?:\/\/|file:|[a-zA-Z]:[\\/]|[\\/]|(?:authorization|bearer|password|secret|token)\s*[=:]/i;

function sanitizeRendererLogToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || UNSAFE_RENDERER_LOG_VALUE.test(trimmed)) return undefined;
  const token = trimmed.replace(/[^a-zA-Z0-9_.:-]+/g, "_");
  return token ? token.slice(0, 120) : undefined;
}

function sanitizeRendererLogPayload(
  rawPayload: unknown,
): DesktopRendererLogPayload | null {
  if (!rawPayload || typeof rawPayload !== "object") {
    return null;
  }

  const candidate = rawPayload as Record<string, unknown>;
  const message =
    typeof candidate.message === "string" ? candidate.message.trim() : "";
  if (!ALLOWED_RENDERER_LOG_MESSAGES.has(message)) return null;

  const level = typeof candidate.level === "string" ? candidate.level : "info";
  const category = candidate.category === "lifecycle" ? "lifecycle" : "general";
  const parsedTimestamp =
    typeof candidate.timestamp === "string"
      ? Date.parse(candidate.timestamp)
      : Number.NaN;
  const timestamp = new Date(
    Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now(),
  ).toISOString();
  const data: Record<string, string | undefined> = {};

  if (candidate.data && typeof candidate.data === "object") {
    for (const [key, value] of Object.entries(
      candidate.data as Record<string, unknown>,
    )) {
      if (!ALLOWED_RENDERER_LOG_DATA_KEYS.has(key)) continue;
      const token = sanitizeRendererLogToken(value);
      if (token) data[key] = token;
    }
  }

  return {
    level:
      level === "log" ||
      level === "warn" ||
      level === "error" ||
      level === "info" ||
      level === "debug"
        ? level
        : "info",
    message,
    data,
    category,
    timestamp,
  };
}

function formatRendererLogMessage(payload: DesktopRendererLogPayload): string {
  const detailEntries = Object.entries(payload.data)
    .filter(([, value]) => typeof value === "string" && value.length > 0)
    .map(([key, value]) => `${key}=${value}`);

  const detailSuffix =
    detailEntries.length > 0 ? ` ${detailEntries.join(" ")}` : "";
  return `[renderer:${payload.level}:${payload.category}] ${payload.timestamp} ${payload.message}${detailSuffix}`;
}

function getOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function isTrustedIpcSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (
    connectedOnly &&
    (!packagedWeb?.listening ||
      !event.senderFrame ||
      event.sender !== mainWindow?.webContents)
  )
    return false;
  const appOrigin = getOrigin(resolveAppUrl());
  if (!appOrigin) {
    return false;
  }

  const senderFrame = event.senderFrame;
  if (senderFrame) {
    const senderMainFrame = event.sender.mainFrame;
    if (senderFrame !== senderMainFrame) {
      return false;
    }
    return getOrigin(senderFrame.url) === appOrigin;
  }

  return getOrigin(event.sender.getURL()) === appOrigin;
}

function isTrustedDiagnosticsIpcSender(
  event: IpcMainEvent | IpcMainInvokeEvent,
  channel: string,
): boolean {
  if (
    event.sender !== mainWindow?.webContents ||
    !DIAGNOSTICS_SAFE_IPC_CHANNELS.has(channel)
  ) {
    return false;
  }

  const senderFrame = event.senderFrame;
  if (senderFrame && senderFrame !== event.sender.mainFrame) {
    return false;
  }

  const senderUrl = senderFrame?.url || event.sender.getURL();
  if (!senderUrl) {
    return false;
  }

  try {
    const parsed = new URL(senderUrl);
    if (parsed.protocol !== "file:") {
      return false;
    }

    const diagnosticsPath = normalizeFsPath(
      join(__dirname, "../renderer/index.html"),
    );
    return normalizeFsPath(fileURLToPath(parsed)) === diagnosticsPath;
  } catch {
    return false;
  }
}

function assertTrustedIpcSender(
  event: IpcMainInvokeEvent,
  channel: string,
): void {
  if (isTrustedIpcSender(event)) {
    return;
  }

  const senderUrl =
    event.senderFrame?.url || event.sender.getURL() || "unknown";
  logDesktop(`Blocked IPC channel ${channel} from ${senderUrl}`);
  throw new Error("Unauthorized IPC sender");
}

function getDesktopCoverCacheStore() {
  if (ownersClosing) throw new Error("Desktop is shutting down");
  desktopMediaCacheStore ??= createDesktopMediaCacheStore(
    join(app.getPath("userData"), "cache", "client-media"),
    cachedCoverUrl,
  ).catch((error: unknown) => {
    desktopMediaCacheStore = null;
    throw error;
  });
  return desktopMediaCacheStore;
}

function getDesktopReadCacheStore() {
  if (ownersClosing) throw new Error("Desktop is shutting down");
  desktopClientCacheStore ??= createDesktopClientCacheStore(
    join(app.getPath("userData"), "cache", "client-read.sqlite"),
  ).catch((error: unknown) => {
    desktopClientCacheStore = null;
    throw error;
  });
  return desktopClientCacheStore;
}

function getDesktopLocalDataStore() {
  if (ownersClosing) throw new Error("Desktop is shutting down");
  desktopLocalDataStore ??= createDesktopLocalDataStore(
    join(app.getPath("userData"), "client-data", "client-data.sqlite"),
  ).catch((error: unknown) => {
    desktopLocalDataStore = null;
    throw error;
  });
  return desktopLocalDataStore;
}

registerLocalDataIpcHandlers({
  logDesktop,
  handle: (channel, listener) => ipcMain.handle(channel, listener),
  assertTrusted: assertTrustedIpcSender,
  getStore: getDesktopLocalDataStore,
  notifyPeers: (event, change) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (
        !win.isDestroyed() &&
        win.webContents.id !== event.sender.id &&
        getOrigin(win.webContents.getURL()) === getOrigin(resolveAppUrl())
      ) {
        win.webContents.send(IPC_CHANNELS.localDataChanged, change);
      }
    }
  },
});

registerMediaCacheIpcHandlers({
  handle: (channel, listener) => ipcMain.handle(channel, listener),
  assertTrusted: assertTrustedIpcSender,
  notifyPeers: (event, change) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (
        !win.isDestroyed() &&
        win.webContents.id !== event.sender.id &&
        getOrigin(win.webContents.getURL()) === getOrigin(resolveAppUrl())
      ) {
        win.webContents.send(IPC_CHANNELS.mediaCacheInvalidated, change);
      }
    }
  },
  getStore: getDesktopCoverCacheStore,
});

registerClientCacheIpcHandlers({
  handle: (channel, listener) => {
    ipcMain.handle(channel, listener);
  },
  assertTrusted: assertTrustedIpcSender,
  getStore: getDesktopReadCacheStore,
  notifyPeers: (event, change) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (
        !win.isDestroyed() &&
        win.webContents.id !== event.sender.id &&
        getOrigin(win.webContents.getURL()) === getOrigin(resolveAppUrl())
      ) {
        win.webContents.send(IPC_CHANNELS.clientCacheInvalidated, change);
      }
    }
  },
});

function assertTrustedDiagnosticsIpcSender(
  event: IpcMainInvokeEvent,
  channel: string,
): void {
  if (
    isTrustedIpcSender(event) ||
    isTrustedDiagnosticsIpcSender(event, channel)
  ) {
    return;
  }

  const senderUrl =
    event.senderFrame?.url || event.sender.getURL() || "unknown";
  logDesktop(`Blocked IPC channel ${channel} from ${senderUrl}`);
  throw new Error("Unauthorized IPC sender");
}

function toDosDateTime(date: Date): { date: number; time: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  return { date: dosDate, time: dosTime };
}

function crc32(buffer: Buffer): number {
  let crc = 0 ^ -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i] || 0;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ -1) >>> 0;
}

function createZipArchive(
  entries: Array<{ name: string; data: Buffer }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  const now = toDosDateTime(new Date());

  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const data = entry.data;
    const crc = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(now.time, 10);
    localHeader.writeUInt16LE(now.date, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuffer, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(now.time, 12);
    centralHeader.writeUInt16LE(now.date, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const localData = Buffer.concat(localParts);

  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(localData.length, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([localData, centralDirectory, endRecord]);
}

function getSmokeExitDelayMs(): number | null {
  const value = process.env.NOQUITLINGO_DESKTOP_SMOKE_TEST_EXIT_AFTER_LOAD_MS;
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.floor(parsed);
}

function scheduleSmokeExitIfNeeded(): void {
  if (smokeExitScheduled) {
    return;
  }

  const delay = getSmokeExitDelayMs();
  if (delay === null) {
    return;
  }

  smokeExitScheduled = true;
  logDesktop(
    `Smoke mode enabled. Auto-quit in ${delay}ms after successful load.`,
  );
  setTimeout(() => {
    app.exit(0);
  }, delay);
}

function readLinuxProcText(pid: number, name: string): string | null {
  try {
    return readFileSync(`/proc/${pid}/${name}`, "utf8");
  } catch {
    return null;
  }
}

function collectLinuxProcSnapshot(pid: number) {
  const statusText = readLinuxProcText(pid, "status") || "";
  const status: Record<string, string> = {};
  const selectedStatusFields = new Set([
    "Uid",
    "Gid",
    "CapEff",
    "NoNewPrivs",
    "Seccomp",
    "Seccomp_filters",
    "NSpid",
  ]);
  for (const line of statusText.split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator);
    if (selectedStatusFields.has(key)) {
      status[key] = line.slice(separator + 1).trim();
    }
  }

  const namespaces: Record<string, string | null> = {};
  for (const name of LINUX_SANDBOX_NAMESPACE_NAMES) {
    try {
      namespaces[name] = readlinkSync(`/proc/${pid}/ns/${name}`);
    } catch {
      namespaces[name] = null;
    }
  }

  const rawCommandLine = readLinuxProcText(pid, "cmdline") || "";
  return {
    pid,
    cmdline: rawCommandLine.split("\0").filter(Boolean),
    status,
    namespaces,
    uidMap: readLinuxProcText(pid, "uid_map")?.trim() || null,
    gidMap: readLinuxProcText(pid, "gid_map")?.trim() || null,
    setgroups: readLinuxProcText(pid, "setgroups")?.trim() || null,
  };
}

function attachLinuxSandboxRuntimeReport(win: BrowserWindow): void {
  if (
    process.platform !== "linux" ||
    !parseBool(process.env.NOQUITLINGO_DESKTOP_LINUX_SANDBOX_TEST)
  ) {
    return;
  }

  win.webContents.once("did-finish-load", () => {
    try {
      const rendererPid = win.webContents.getOSProcessId();
      if (!Number.isInteger(rendererPid) || rendererPid <= 0) {
        throw new Error(`Invalid renderer PID: ${rendererPid}`);
      }
      const reportPath = join(
        app.getPath("userData"),
        LINUX_SANDBOX_RUNTIME_REPORT_FILE,
      );
      mkdirSync(dirname(reportPath), { recursive: true });
      const report = {
        schemaVersion: 1,
        platform: process.platform,
        capturedAt: new Date().toISOString(),
        main: collectLinuxProcSnapshot(process.pid),
        renderer: collectLinuxProcSnapshot(rendererPid),
      };
      writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      logDesktop(`Linux sandbox runtime report written: ${reportPath}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logDesktop(`Linux sandbox runtime report failed: ${message}`);
    }
  });
}

async function applyManagedBackendSettingsChange(
  previousSettings: DesktopSettingsSnapshot,
  nextSettings: DesktopSettingsSnapshot,
): Promise<void> {
  const previousDir = normalizeContentDownloadDirFromSettings(previousSettings);
  const nextDir = normalizeContentDownloadDirFromSettings(nextSettings);
  const previousDictionaryArtifactDir =
    normalizeDictionaryArtifactDirFromSettings(previousSettings);
  const nextDictionaryArtifactDir =
    normalizeDictionaryArtifactDirFromSettings(nextSettings);
  const runtimeModeChanged =
    previousSettings.desktopRuntimeMode !== nextSettings.desktopRuntimeMode;
  // Don't leave the old ASR destination running after a Local-Only edit.
  const asrSettingsChanged =
    nextSettings.desktopRuntimeMode === "local-only" &&
    (["realtime_caption", "transcription"] as const).some(
      (domain) =>
        JSON.stringify(previousSettings.providerSettings?.[domain]) !==
        JSON.stringify(nextSettings.providerSettings?.[domain]),
    );
  const backendEnvironmentChanged =
    asrSettingsChanged ||
    previousDir !== nextDir ||
    runtimeModeChanged ||
    JSON.stringify(previousSettings.network) !==
      JSON.stringify(nextSettings.network);
  const dictionaryEnvironmentChanged =
    previousDictionaryArtifactDir !== nextDictionaryArtifactDir ||
    runtimeModeChanged;

  if (!backendEnvironmentChanged && !dictionaryEnvironmentChanged) {
    return;
  }

  if (dictionaryEnvironmentChanged) {
    const dictionaryMode =
      managedDictionaryServiceController.getDictionaryMode();
    if (dictionaryMode !== "off" && dictionaryMode !== "external") {
      logDesktop(
        `Desktop dictionary settings changed. Reloading managed dictionary service (${dictionaryMode}) to apply updated artifact environment.`,
      );
      await managedDictionaryServiceController.stop();
      const startupIssue =
        await managedDictionaryServiceController.startIfNeeded();
      if (startupIssue) {
        logDesktop(
          `Managed dictionary restart after settings update failed: ${startupIssue.title} - ${startupIssue.message}`,
        );
      }
    }
  }

  if (backendEnvironmentChanged) {
    const mode = managedBackendController.getBackendMode();
    if (mode === "off" || mode === "external") {
      return;
    }

    logDesktop(
      `Desktop runtime settings changed. Reloading managed backend (${mode}) to apply updated runtime/database/content environment.`,
    );
    await managedBackendController.stop();
    const startupIssue = await managedBackendController.startIfNeeded();
    if (startupIssue) {
      logDesktop(
        `Managed backend restart after settings update failed: ${startupIssue.title} - ${startupIssue.message}`,
      );
    }
  }
}

async function startDesktopRuntime(): Promise<StartupIssue | undefined> {
  if (connectedOnly) {
    if (packagedWeb?.listening) return;
    try {
      packagedWeb = await startPackagedWeb(join(process.resourcesPath, "web"));
      if (isQuitting) packagedWeb.close();
      return;
    } catch (error) {
      return {
        code: "web_app_unreachable",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.connectionFailed"),
        diagnosticDetail: `Packaged web startup failed: ${(error as NodeJS.ErrnoException).code ?? "missing assets"}`,
      };
    }
  }
  const dictionaryStartupIssue =
    await managedDictionaryServiceController.startIfNeeded();
  if (dictionaryStartupIssue) {
    return dictionaryStartupIssue;
  }

  if (!isQuitting) return managedBackendController.startIfNeeded();
}

let retryingRuntime = false;

async function retryDesktopRuntimeLoad(): Promise<void> {
  if (
    openingFirstWindow ||
    retryingRuntime ||
    localRecoveryInstalling ||
    isQuitting
  )
    return;
  retryingRuntime = true;
  try {
    const startupIssue = await startDesktopRuntime();
    if (localRecoveryInstalling || isQuitting) return;
    if (startupIssue) {
      if (mainWindow) {
        await showStartupIssue(mainWindow, startupIssue);
      } else {
        createMainWindow(startupIssue);
      }
      return;
    }

    if (mainWindow) {
      await loadWindowUrl(mainWindow);
    } else {
      createMainWindow();
    }
    deepLinks.flush();
  } finally {
    retryingRuntime = false;
  }
}

function resolveAppUrl() {
  if (connectedOnly) return PACKAGED_WEB_ORIGIN;
  if (process.env.NOQUITLINGO_DESKTOP_WEB_URL) {
    return process.env.NOQUITLINGO_DESKTOP_WEB_URL;
  }
  return app.isPackaged ? PROD_URL : DEV_URL;
}

function isLoopbackHttpUrl(rawUrl: string, allowHttps = false): boolean {
  try {
    const parsed = new URL(rawUrl);
    const hostname = parsed.hostname.toLowerCase();
    return (
      (parsed.protocol === "http:" ||
        (allowHttps && parsed.protocol === "https:")) &&
      (hostname === "localhost" ||
        hostname === "127.0.0.1" ||
        hostname === "::1" ||
        hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function getEffectiveBackendBaseUrl(): string {
  // Native downloads follow the active account, not an in-progress sign-in.
  const active = backendTransport.getActiveBase();
  if (active || connectedOnly) return active ?? "";
  // Same-origin sidecar and Local-Only sessions have no remote binding.
  const snapshot = readDesktopSettingsSnapshot();
  const overrideEnabled = snapshot?.backendOverrideEnabled === true;
  const overrideBaseUrl =
    typeof snapshot?.backendBaseUrl === "string"
      ? snapshot.backendBaseUrl.trim()
      : "";
  if (overrideEnabled && overrideBaseUrl) {
    return overrideBaseUrl.replace(/\/$/, "");
  }
  return managedBackendController.getBackendBaseUrl();
}

function isAllowedExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }

  const allowedOrigins = getConfiguredExternalOrigins();
  if (!allowedOrigins) {
    return true;
  }

  return allowedOrigins.has(parsed.origin);
}

function applyPermissionSecurity(win: BrowserWindow): void {
  const appOrigin = getOrigin(resolveAppUrl());
  const ses = win.webContents.session;

  const isTrustedRequest = (requestingUrl: string | undefined): boolean => {
    if (!requestingUrl) {
      return false;
    }
    return getOrigin(requestingUrl) === appOrigin;
  };

  const isAllowedPermission = (permission: string): boolean => {
    return permission === "media" || permission === "notifications";
  };

  ses.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const requestUrl = details.requestingUrl || webContents.getURL();
      const allowed =
        isTrustedRequest(requestUrl) && isAllowedPermission(permission);
      callback(allowed);

      if (!allowed) {
        logDesktop(
          `Permission denied: ${permission} from ${requestUrl || "unknown"}`,
        );
      }
    },
  );

  ses.setPermissionCheckHandler(
    (_webContents, permission, requestingOrigin) => {
      return (
        isTrustedRequest(requestingOrigin) && isAllowedPermission(permission)
      );
    },
  );
}

function getRuntimeInfo(): RuntimeInfo {
  const snapshot = readDesktopSettingsSnapshot();
  const backendMode = managedBackendController.getBackendMode();
  const backendBaseUrl = getEffectiveBackendBaseUrl();
  const managedBackendBaseUrl = managedBackendController.getBackendBaseUrl();
  const localContentBaseUrl =
    backendMode !== "off" && isLoopbackHttpUrl(managedBackendBaseUrl)
      ? managedBackendBaseUrl
      : undefined;
  const dictionaryBaseUrl = connectedOnly
    ? ""
    : managedDictionaryServiceController.getDictionaryBaseUrl();
  const configuredContentRoot =
    normalizeContentDownloadDirFromSettings(snapshot);
  const inheritedContentRoot =
    typeof process.env.CONTENT_ROOT === "string"
      ? process.env.CONTENT_ROOT.trim()
      : "";
  return {
    platform: process.platform,
    appVersion: app.getVersion(),
    desktopRuntimeMode: snapshot.desktopRuntimeMode,
    cloudSyncEnabled: snapshot.cloudSyncEnabled,
    localMergeRequired: snapshot.localMergeRequired,
    recoveryFallback: false,
    backendMode,
    backendBaseUrl,
    backendIsLocal: !connectedOnly && isLoopbackHttpUrl(backendBaseUrl),
    localContentBaseUrl,
    contentRoot: configuredContentRoot || inheritedContentRoot || undefined,
    dictionaryMode: managedDictionaryServiceController.getDictionaryMode(),
    dictionaryBaseUrl,
    dictionaryIsLocal: isLoopbackHttpUrl(dictionaryBaseUrl),
    appUrl: resolveAppUrl(),
    logPath: getDesktopLogPath(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeNotificationRequest(
  raw: unknown,
): DesktopNotificationRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const body = typeof raw.body === "string" ? raw.body.trim() : "";
  if (!title) {
    return null;
  }

  return {
    title: title.slice(0, 120),
    body: body.slice(0, 400),
  };
}

function sendRendererKey(keyCode: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.webContents.sendInputEvent({
    type: "keyDown",
    keyCode,
  });
  mainWindow.webContents.sendInputEvent({
    type: "keyUp",
    keyCode,
  });
}

async function promptRelaunch(): Promise<void> {
  const response = await dialog.showMessageBox({
    type: "error",
    title: translateDesktopMessage("desktop:startup.restart.title"),
    message: translateDesktopMessage("desktop:startup.restart.message"),
    detail: translateDesktopMessage("desktop:startup.restart.detail"),
    buttons: [
      translateDesktopMessage("desktop:startup.restart.relaunch"),
      translateDesktopMessage("desktop:startup.restart.closeApp"),
    ],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });

  if (response.response === 0) {
    app.relaunch();
  }
  app.exit(0);
}

function attachWindowCrashHandlers(win: BrowserWindow): void {
  win.webContents.on("render-process-gone", (_event, details) => {
    logDesktop(
      `Renderer process gone reason=${details.reason} exitCode=${details.exitCode}`,
    );
    void promptRelaunch();
  });

  win.on("unresponsive", () => {
    logDesktop("Window became unresponsive.");
  });
}

async function showStartupIssue(win: BrowserWindow, issue: StartupIssue) {
  logDesktop(
    `Desktop startup failure operation=desktop.runtime.start code=${issue.code}: ${issue.diagnosticDetail}`,
  );
  await win.loadFile(join(__dirname, "../renderer/index.html"), {
    query: {
      locale: getDesktopLocaleResolution().locale,
      title: issue.title,
      message: issue.message,
      localRecoveryAllowed: isLocalRecoveryAllowed() ? "1" : "0",
    },
  });
}

function isSameOriginNavigationAbort(
  error: unknown,
  targetUrl: string,
  currentUrl: string,
): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  if (code !== "ERR_ABORTED" && !message.includes("ERR_ABORTED")) {
    return false;
  }
  try {
    return (
      Boolean(currentUrl) &&
      new URL(currentUrl).origin === new URL(targetUrl).origin
    );
  } catch {
    return false;
  }
}

function bundledServicesReady() {
  if (connectedOnly) return packagedWeb?.listening === true;
  return (
    managedBackendController.isReady() &&
    managedDictionaryServiceController.isReady()
  );
}

async function loadWindowUrl(win: BrowserWindow, retries = 30) {
  // Menu reloads and window reactivation can bypass the initial startup path.
  if (!bundledServicesReady()) {
    return showStartupIssue(win, {
      code: "web_app_unreachable",
      title: translateDesktopMessage("desktop:startup.title"),
      message: translateDesktopMessage("desktop:startup.connectionFailed"),
      diagnosticDetail: "Bundled services have not confirmed readiness.",
    });
  }
  const url = resolveAppUrl();
  try {
    logDesktop(`Loading app URL: ${url}`);
    await win.loadURL(url);
    scheduleSmokeExitIfNeeded();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const currentUrl = win.webContents.getURL();
    if (isSameOriginNavigationAbort(error, url, currentUrl)) {
      logDesktop(
        `Initial load was replaced by same-origin navigation: ${currentUrl}`,
      );
      scheduleSmokeExitIfNeeded();
      return;
    }
    logDesktop(`Failed to load URL ${url}: ${message}`);
    if (retries <= 0) {
      await showStartupIssue(win, {
        code: "web_app_unreachable",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.connectionFailed"),
        diagnosticDetail: `Target URL: ${url}`,
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await loadWindowUrl(win, retries - 1);
  }
}

function applyWindowSecurity(win: BrowserWindow): void {
  const appOrigin = getOrigin(resolveAppUrl());

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    const targetOrigin = getOrigin(url);
    if (targetOrigin && targetOrigin === appOrigin) {
      if (connectedOnly && !packagedWeb?.listening) event.preventDefault();
      return;
    }
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });
}

function createMainWindow(startupIssue?: StartupIssue) {
  if (localRecoveryInstalling || isQuitting) return;
  const windowIconPath = resolveMainWindowIconPath();
  const styleOptions = getDesktopWindowStyleOptions();

  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    icon: windowIconPath,
    ...styleOptions,
    webPreferences: {
      preload: resolvePreloadPath(),
      additionalArguments: [
        ...desktopAutoUpdater.rendererArguments,
        ...(connectedOnly ? ["--noquitlingo-connected-only"] : []),
        ...(comicOcr
          ? [`--noquitlingo-comic-ocr-origin=${rendererOrigin}`]
          : []),
        ...(podcastTranscription
          ? [`--noquitlingo-podcast-device-origin=${rendererOrigin}`]
          : []),
        ...(localDictionariesEnabled()
          ? [
              "--noquitlingo-linked-dictionaries=1",
              ...(dictionaryRuntimeEnabled()
                ? ["--noquitlingo-dictionary-runtime=1"]
                : []),
            ]
          : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.platform === "win32") {
    win.setHasShadow(true);
  }

  win.once("ready-to-show", () => {
    win.show();
  });

  applyNativeRoundedShape(win);
  win.on("resize", () => {
    applyNativeRoundedShape(win);
  });
  win.on("maximize", () => {
    applyNativeRoundedShape(win);
  });
  win.on("unmaximize", () => {
    applyNativeRoundedShape(win);
  });

  if (
    !app.isPackaged &&
    process.env.NOQUITLINGO_DESKTOP_OPEN_DEVTOOLS === "true"
  ) {
    win.webContents.openDevTools({ mode: "detach" });
  }

  applyWindowSecurity(win);
  applyDesktopRendererPolish(win, logDesktop);
  applyPermissionSecurity(win);
  attachWindowCrashHandlers(win);
  attachLinuxSandboxRuntimeReport(win);

  mainWindow = win;
  syncContextInspectorRuntime();
  win.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      comicOcr?.disconnect();
      podcastTranscription?.disconnect();
      backendTransport.disconnect();
      desktopAutoUpdater.disconnect();
    }
  });
  win.webContents.on("render-process-gone", () => {
    comicOcr?.disconnect();
    podcastTranscription?.disconnect();
    backendTransport.disconnect();
    desktopAutoUpdater.disconnect();
    desktopActivityHub.disconnectDesktopRenderer();
  });
  win.on("closed", () => {
    comicOcr?.disconnect();
    podcastTranscription?.disconnect();
    backendTransport.disconnect();
    desktopAutoUpdater.disconnect();
    desktopActivityHub.disconnectDesktopRenderer();
    mainWindow = null;
    syncContextInspectorRuntime();
  });

  win.on("close", (event) => {
    if (shutdownInProgress && !shutdownComplete) {
      event.preventDefault();
      return;
    }
    if (shouldEnableTray() && !isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  if (startupIssue) void showStartupIssue(win, startupIssue);
  else void loadWindowUrl(win);
  return win;
}

function showMainWindow() {
  if (openingFirstWindow || isQuitting || localRecoveryInstalling) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  revealWindow(mainWindow);
}

const trayManager = createTrayManager({
  shouldEnableTray,
  isStarting: () => openingFirstWindow || isQuitting,
  loadDesktopIcon,
  getDesktopTaskSummary: () => desktopTaskStore.getSummary(),
  contextInspector: {
    isAvailable: isContextInspectorFeatureAvailable,
    isEnabled: resolveContextInspectorEnabled,
    isLocked: () => getContextInspectorEnvOverride() !== undefined,
    setEnabled: setContextInspectorEnabled,
    show: showContextInspector,
  },
  showMainWindow,
  openTaskCenter: () => {
    if (!bundledServicesReady()) return;
    if (!mainWindow) {
      createMainWindow();
      return;
    }

    const base = resolveAppUrl().replace(/\/$/, "");
    void mainWindow.loadURL(`${base}/podcast/downloads`);
    revealWindow(mainWindow);
  },
  retryLoad: () => {
    void retryDesktopRuntimeLoad();
  },
  quitApp: () => {
    isQuitting = true;
    app.quit();
  },
});
refreshTrayMenu = trayManager.rebuildTrayMenu;

registerActivityIpcHandlers({
  getMainWindow: () => mainWindow,
  getActivityCaptureEnabled: () => activityCaptureEnabled,
  isTrustedMainWindowSender: isTrustedIpcSender,
  hub: desktopActivityHub,
  inspector: contextInspectorController,
  closeInspector: closeContextInspector,
  logDesktop,
});

ipcMain.handle(IPC_CHANNELS.openLogDir, async (event) => {
  assertTrustedDiagnosticsIpcSender(event, IPC_CHANNELS.openLogDir);
  const result = await shell.openPath(getDesktopLogDir());
  if (result) {
    logDesktop(
      "Desktop operation failed operation=desktop.logs.open code=open_failed",
    );
  }
  return result || "";
});

ipcMain.handle(
  IPC_CHANNELS.writeRendererLog,
  async (event, rawPayload: unknown) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.writeRendererLog);
    const payload = sanitizeRendererLogPayload(rawPayload);
    if (!payload) {
      return false;
    }

    logDesktop(formatRendererLogMessage(payload));
    return true;
  },
);

ipcMain.on(IPC_CHANNELS.retryLoad, (event) => {
  if (
    !isTrustedIpcSender(event) &&
    !isTrustedDiagnosticsIpcSender(event, IPC_CHANNELS.retryLoad)
  ) {
    const senderUrl =
      event.senderFrame?.url || event.sender.getURL() || "unknown";
    logDesktop(
      `Blocked IPC channel ${IPC_CHANNELS.retryLoad} from ${senderUrl}`,
    );
    return;
  }
  if (!mainWindow) {
    return;
  }
  void retryDesktopRuntimeLoad();
});

ipcMain.handle(IPC_CHANNELS.openExternal, async (_event, rawUrl: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.openExternal);
  if (typeof rawUrl !== "string") {
    return false;
  }

  const url = rawUrl.trim();
  if (!isAllowedExternalUrl(url)) {
    return false;
  }

  await shell.openExternal(url);
  return true;
});

function isLocalRecoveryAllowed(): boolean {
  const mode = managedBackendController.getBackendMode();
  const dictionaryMode = managedDictionaryServiceController.getDictionaryMode();
  return (
    !allowMultiInstance &&
    !isQuitting &&
    !localRecoveryInstalling &&
    readDesktopSettingsSnapshot().desktopRuntimeMode === "local-only" &&
    (mode === "managed" || mode === "sidecar") &&
    isLoopbackHttpUrl(managedBackendController.getBackendBaseUrl()) &&
    dictionaryMode !== "external" &&
    (dictionaryMode === "off" ||
      isLoopbackHttpUrl(
        managedDictionaryServiceController.getDictionaryBaseUrl(),
      ))
  );
}

function runDesktopLocalRecovery(request: Record<string, unknown>) {
  const command = resolveLocalRecoveryCommand({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    cwd: process.cwd(),
  });
  return runLocalRecoveryCommand(command, {
    ...request,
    user_data: app.getPath("userData"),
  });
}

const localRecoveryController = createLocalRecoveryController({
  isAllowed: isLocalRecoveryAllowed,
  freezeSettings: () => getDesktopSettingsStore().freezeWrites(),
  translate: translateDesktopMessage,
  run: runDesktopLocalRecovery,
  dialogs: {
    save: (options) =>
      mainWindow
        ? dialog.showSaveDialog(mainWindow, options)
        : dialog.showSaveDialog(options),
    open: (options) =>
      mainWindow
        ? dialog.showOpenDialog(mainWindow, options)
        : dialog.showOpenDialog(options),
    confirm: (options) =>
      mainWindow
        ? dialog.showMessageBox(mainWindow, options)
        : dialog.showMessageBox(options),
  },
  async getContext(purpose) {
    let profile = null;
    try {
      profile = getDesktopProfileStore().getLocalProfile();
    } catch {
      // A damaged/empty profile must not make the diagnostic restore entry
      // unusable. The exact old file is still preserved by the installer.
    }
    const backendBaseUrl = managedBackendController.getBackendBaseUrl();
    let contentRoot: string | undefined;
    let dictionaryRoot: string | undefined;
    if (purpose === "backup") {
      if (!profile) throw new Error("recovery.unavailable");
      const response = await fetch(
        `${backendBaseUrl}/api/desktop-local/runtime`,
        {
          headers: { "X-NoQuitLingo-Local-Profile-Id": profile.localProfileId },
          signal: AbortSignal.timeout(15_000),
          redirect: "error",
        },
      );
      if (!response.ok) throw new Error("recovery.unavailable");
      const runtime = (await response.json()) as { content_root?: unknown };
      if (
        typeof runtime.content_root !== "string" ||
        runtime.content_root.length > 8192 ||
        !isAbsolute(runtime.content_root)
      )
        throw new Error("recovery.invalid_root");
      contentRoot = runtime.content_root;
      const configuredDictionary =
        getManagedDictionaryEnv().DICTIONARY_ARTIFACTS_DIR;
      if (configuredDictionary && existsSync(configuredDictionary))
        dictionaryRoot = configuredDictionary;
    }
    return {
      profileId: profile?.localProfileId ?? null,
      profileName: profile?.displayName ?? "",
      backendBaseUrl,
      contentRoot,
      dictionaryRoot,
    };
  },
  async install(stageId, context, restoredProfileId) {
    localRecoveryInstalling = true;
    try {
      // Stop renderers first: no late settings mutation, new local request or
      // client-cache publication can originate while owners are being replaced.
      for (const win of BrowserWindow.getAllWindows()) win.destroy();
      await managedBackendController.stopForRecovery();
      await managedDictionaryServiceController.stopForRecovery();
      const healthUrls = [managedBackendController.getBackendHealthUrl()];
      if (managedDictionaryServiceController.getDictionaryMode() !== "off")
        healthUrls.push(
          managedDictionaryServiceController.getDictionaryHealthUrl(),
        );
      for (const healthUrl of healthUrls) {
        let unexpectedOwner = false;
        try {
          await fetch(healthUrl, {
            signal: AbortSignal.timeout(1500),
            redirect: "error",
          });
          // Even an unhealthy service can still own the DB/artifact root.
          unexpectedOwner = true;
        } catch {
          /* No service response is expected after confirmed shutdown. */
        }
        if (unexpectedOwner) throw new Error("recovery.owner_stop_failed");
      }
      desktopProfileStore?.closeForRecovery();
      desktopProfileStore = null;
      const openedCaches = await Promise.allSettled([
        getDesktopReadCacheStore(),
        getDesktopCoverCacheStore(),
      ]);
      let cacheUnavailable = openedCaches.some(
        (result) => result.status === "rejected",
      );
      for (const result of openedCaches) {
        if (result.status !== "fulfilled") continue;
        try {
          for (const profileId of new Set([
            context.profileId,
            restoredProfileId,
          ])) {
            if (!profileId) continue;
            const scope = createCacheScope(
              context.backendBaseUrl,
              `local:${profileId}`,
            );
            await result.value.invalidate(scope);
          }
        } catch {
          cacheUnavailable = true;
        } finally {
          // A failed close still fails closed; never rename a possibly live DB.
          await result.value.close();
        }
      }
      desktopClientCacheStore = null;
      desktopMediaCacheStore = null;
      if (cacheUnavailable) {
        quarantineLocalReadCaches(app.getPath("userData"));
        logDesktop("Rebuildable read caches retired for local recovery.");
      }
      const intentId = beginLocalRecoveryInstallation(app.getPath("userData"));
      const installed = await runDesktopLocalRecovery({
        operation: "install",
        stage_id: stageId,
        intent_id: intentId,
      });
      if (!installed.ok || installed.result.state !== "committed")
        throw new Error("recovery.install_failed");
      app.relaunch();
      app.quit();
    } catch {
      // No owner is reopened here, including when the worker's termination is
      // uncertain. Startup must first acquire its lock and recover the journal.
      await dialog.showMessageBox({
        type: "error",
        title: translateDesktopMessage("desktop:localRecovery.title"),
        message: translateDesktopMessage("desktop:localRecovery.blocked"),
        buttons: [translateDesktopMessage("desktop:startup.restart.closeApp")],
        noLink: true,
      });
      app.quit();
    }
  },
});

ipcMain.handle(IPC_CHANNELS.createLocalRecoveryArchive, (event, ...args) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.createLocalRecoveryArchive);
  if (args.length) return { status: "failed", reason: "unavailable" };
  return localRecoveryController.backup();
});
ipcMain.handle(IPC_CHANNELS.restoreLocalRecoveryArchive, (event, ...args) => {
  assertTrustedDiagnosticsIpcSender(
    event,
    IPC_CHANNELS.restoreLocalRecoveryArchive,
  );
  if (args.length) return { status: "failed", reason: "unavailable" };
  return localRecoveryController.restore();
});

ipcMain.handle(IPC_CHANNELS.getRuntimeInfo, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.getRuntimeInfo);
  return getRuntimeInfo();
});

ipcMain.handle(IPC_CHANNELS.profileStoreGetStatus, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.profileStoreGetStatus);
  try {
    return getDesktopProfileStore().getStatus();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logDesktop(`Desktop local store unavailable: ${message}`);
    return {
      available: false,
      databasePath: getDesktopProfileStorePath(),
      schemaVersion: 1,
      profileCount: 0,
      pendingSyncCount: 0,
      lastError: "Local profile storage is unavailable.",
    };
  }
});

ipcMain.handle(IPC_CHANNELS.localProfileGet, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.localProfileGet);
  try {
    return getDesktopProfileStore().getLocalProfile();
  } catch (error) {
    logDesktop(
      `Failed to read local profile: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
});

ipcMain.handle(IPC_CHANNELS.localProfileEnsure, (event, request: unknown) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.localProfileEnsure);
  try {
    return getDesktopProfileStore().ensureLocalProfile(
      isRecord(request) ? request : {},
    );
  } catch (error) {
    logDesktop(
      `Failed to ensure local profile: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
});

ipcMain.handle(IPC_CHANNELS.upsertTask, (_event, rawTask: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.upsertTask);
  const updated = desktopTaskStore.upsert(rawTask);
  if (!updated) {
    return false;
  }
  trayManager.rebuildTrayMenu();
  return true;
});

ipcMain.handle(IPC_CHANNELS.removeTask, (_event, rawTaskId: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.removeTask);
  const removed = desktopTaskStore.remove(rawTaskId);
  if (removed) {
    trayManager.rebuildTrayMenu();
  }
  return removed;
});

ipcMain.handle(IPC_CHANNELS.listTasks, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.listTasks);
  return desktopTaskStore.list();
});

ipcMain.handle(IPC_CHANNELS.clearTasks, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.clearTasks);
  desktopTaskStore.clear();
  trayManager.rebuildTrayMenu();
  return true;
});

ipcMain.handle(IPC_CHANNELS.getSettingsSnapshot, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.getSettingsSnapshot);
  return readDesktopSettingsSnapshot();
});

async function commitDesktopSettingsPatch(rawPatch: unknown) {
  if (
    isQuitting ||
    !isRecord(rawPatch) ||
    (connectedOnly && rawPatch.desktopRuntimeMode === "local-only")
  ) {
    return null;
  }

  try {
    return runtimeSettings(
      await getDesktopSettingsStore().patchSettingsSnapshot(rawPatch),
    );
  } catch (error) {
    logDesktop(
      `Failed to patch desktop settings snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

ipcMain.handle(
  IPC_CHANNELS.patchSettingsSnapshot,
  async (event, rawPatch: unknown) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.patchSettingsSnapshot);
    return commitDesktopSettingsPatch(rawPatch);
  },
);

// Compatibility for older preload bundles. Full replacement is intentionally
// unavailable; all renderer writes merge through the serialized patch store.
ipcMain.handle(
  IPC_CHANNELS.saveSettingsSnapshot,
  async (event, rawSettings: unknown) => {
    assertTrustedIpcSender(event, IPC_CHANNELS.saveSettingsSnapshot);
    return Boolean(await commitDesktopSettingsPatch(rawSettings));
  },
);

ipcMain.handle(IPC_CHANNELS.exportDiagnosticsBundle, async (event) => {
  assertTrustedDiagnosticsIpcSender(
    event,
    IPC_CHANNELS.exportDiagnosticsBundle,
  );
  const iso = new Date().toISOString().replace(/[:.]/g, "-");
  const defaultFileName = `noquitlingo-diagnostics-${iso}.zip`;

  const saveDialogOptions = {
    title: translateDesktopMessage("desktop:diagnostics.exportTitle"),
    defaultPath: join(app.getPath("downloads"), defaultFileName),
    filters: [
      {
        name: translateDesktopMessage("desktop:diagnostics.zipFiles"),
        extensions: ["zip"],
      },
    ],
  };
  const saveResult = mainWindow
    ? await dialog.showSaveDialog(mainWindow, saveDialogOptions)
    : await dialog.showSaveDialog(saveDialogOptions);

  if (saveResult.canceled || !saveResult.filePath) {
    return null;
  }

  let logContent = "";
  try {
    const logPath = getDesktopLogPath();
    if (existsSync(logPath)) {
      logContent = readFileSync(logPath, "utf8");
    }
  } catch {
    logContent = "";
  }

  const diagnostics = {
    generatedAt: new Date().toISOString(),
    runtime: getRuntimeInfo(),
    environment: {
      isPackaged: app.isPackaged,
      processVersions: process.versions,
      platform: process.platform,
      arch: process.arch,
    },
    managedBackendActive: managedBackendController.isActive(),
    managedDictionaryActive: managedDictionaryServiceController.isActive(),
    taskSummary: desktopTaskStore.getSummary(),
  };

  let settingsSnapshot: Record<string, unknown> | null = null;
  try {
    const settingsPath = getDesktopSettingsPath();
    if (existsSync(settingsPath)) {
      const raw = readFileSync(settingsPath, "utf8");
      const parsed = JSON.parse(raw);
      if (isRecord(parsed)) {
        settingsSnapshot = parsed;
      }
    }
  } catch {
    settingsSnapshot = null;
  }

  try {
    const zipPayload = createZipArchive([
      {
        name: "runtime.json",
        data: Buffer.from(JSON.stringify(diagnostics, null, 2), "utf8"),
      },
      {
        name: "desktop-main.log",
        data: Buffer.from(logContent, "utf8"),
      },
      {
        name: "desktop-settings.json",
        data: Buffer.from(
          JSON.stringify(settingsSnapshot || {}, null, 2),
          "utf8",
        ),
      },
    ]);
    writeFileSync(saveResult.filePath, zipPayload);
    return saveResult.filePath;
  } catch (error) {
    logDesktop(
      `Failed to export diagnostics bundle: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
});

const podcastMediaTransport = new PodcastMediaTransport(
  () => readDesktopSettingsSnapshot().network,
);
registerPodcastMediaIpc({
  ipcMain,
  transport: podcastMediaTransport,
  assertTrustedIpcSender,
});

registerFileSystemIpcHandlers({
  getMainWindow: () => mainWindow,
  getBackendBaseUrl: getEffectiveBackendBaseUrl,
  assertTrustedIpcSender,
  isDesktopPathAllowed,
  logDesktop,
});
registerAudiobookDownloadIpcHandlers({
  getNetworkSettings: () => readDesktopSettingsSnapshot().network,
  assertTrustedIpcSender,
  getRootPath: () =>
    join(app.getPath("userData"), "downloads", "audiobooks-v1"),
  isApprovedSourceUrl: (url) => {
    try {
      const backend = new URL(getEffectiveBackendBaseUrl());
      const backendPath = backend.pathname.replace(/\/$/, "");
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password &&
        url.origin === backend.origin &&
        url.pathname.startsWith(`${backendPath}/api/content/audiobook/`)
      );
    } catch {
      return false;
    }
  },
  ipcMain,
  logDesktop,
});

ipcMain.handle(IPC_CHANNELS.showNotification, (_event, rawRequest: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.showNotification);
  const request = sanitizeNotificationRequest(rawRequest);
  if (!request || !Notification.isSupported()) {
    return false;
  }

  new Notification({
    title: request.title,
    body: request.body,
    silent: false,
  }).show();
  return true;
});

ipcMain.handle(IPC_CHANNELS.windowMinimize, (event) => {
  assertTrustedDiagnosticsIpcSender(event, IPC_CHANNELS.windowMinimize);
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow) {
    return false;
  }
  targetWindow.minimize();
  return true;
});

ipcMain.handle(IPC_CHANNELS.windowToggleMaximize, (event) => {
  assertTrustedDiagnosticsIpcSender(event, IPC_CHANNELS.windowToggleMaximize);
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow) {
    return false;
  }

  if (targetWindow.isMaximized()) {
    targetWindow.unmaximize();
    return false;
  }

  targetWindow.maximize();
  return true;
});

ipcMain.handle(IPC_CHANNELS.windowClose, (event) => {
  assertTrustedDiagnosticsIpcSender(event, IPC_CHANNELS.windowClose);
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow) {
    return false;
  }
  targetWindow.close();
  return true;
});

ipcMain.handle(IPC_CHANNELS.setNativeTheme, (event, rawTheme: unknown) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.setNativeTheme);
  if (rawTheme !== "system" && rawTheme !== "light" && rawTheme !== "dark") {
    return false;
  }
  nativeTheme.themeSource = rawTheme;
  return true;
});

const allowMultiInstance = parseBool(
  process.env.NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE,
);
const lockAcquired = allowMultiInstance || app.requestSingleInstanceLock();
const rendererOrigin = getOrigin(resolveAppUrl());
const backendTransport = createBackendTransport(
  () =>
    connectedOnly && !packagedWeb?.listening
      ? undefined
      : mainWindow?.webContents,
  rendererOrigin,
);
const nativeResources = isLoopbackHttpUrl(rendererOrigin, true)
  ? app.isPackaged
    ? process.resourcesPath
    : join(__dirname, "../../resources")
  : undefined;
const nativeDeviceOptions = {
  assertTrusted(event: Electron.IpcMainInvokeEvent, channel: string) {
    if (
      ownersClosing ||
      !event.senderFrame ||
      event.sender !== mainWindow?.webContents
    )
      throw new Error("Unauthorized IPC sender");
    assertTrustedIpcSender(event, channel);
  },
  getStore: getDesktopLocalDataStore,
  isActiveBackend(base: string) {
    const active = backendTransport.getActiveBase();
    if (active || connectedOnly) return base === active;
    // Vite and the macOS/Linux sidecar can serve the API on the renderer
    // origin. Preserve each deployment prefix in the exact owner scope.
    return new URL(base).origin === rendererOrigin;
  },
};
const comicHelper = nativeResources && resolveComicHelper(nativeResources);
const comicOcr = comicHelper
  ? registerComicOcr({ executable: comicHelper, ...nativeDeviceOptions })
  : undefined;
const podcastTranscriberDirectory =
  nativeResources && resolvePodcastTranscriberDirectory(nativeResources);
const podcastTranscription = podcastTranscriberDirectory
  ? registerPodcastTranscription({
      runtimeDirectory: podcastTranscriberDirectory,
      ...nativeDeviceOptions,
    })
  : undefined;
const desktopAutoUpdater = createDesktopAutoUpdater({
  rendererOrigin:
    !allowMultiInstance &&
    getSmokeExitDelayMs() === null &&
    (connectedOnly ||
      (rendererOrigin === PROD_URL &&
        !process.env.NOQUITLINGO_DESKTOP_WEB_URL &&
        !process.env.NOQUITLINGO_DESKTOP_BACKEND_SIDECAR_CMD &&
        !process.env.NOQUITLINGO_DESKTOP_BACKEND_CMD &&
        managedBackendController.getBackendMode() === "sidecar" &&
        managedBackendController.getBackendBaseUrl() === PROD_URL))
      ? rendererOrigin
      : null,
  getMainWindow: () => mainWindow,
  showMainWindow,
  isTrustedSender: isTrustedIpcSender,
  canUpdate: () =>
    !isQuitting && !localRecoveryInstalling && bundledServicesReady(),
  install: installDesktopUpdate,
  logDesktop,
});

if (!lockAcquired) {
  app.quit();
}

let openingFirstWindow = true;
const deepLinks = createDeepLinkDispatcher(
  () =>
    !openingFirstWindow &&
    !localRecoveryInstalling &&
    !isQuitting &&
    bundledServicesReady(),
  (rawDeepLink) => {
    void handleDeepLink({
      rawDeepLink,
      resolveAppUrl,
      logDesktop,
      getMainWindow: () => mainWindow,
      createMainWindow,
    });
  },
);
const startupDeepLink = findDeepLinkFromArgs(process.argv);
if (startupDeepLink) deepLinks.dispatch(startupDeepLink);

app.on("second-instance", (_event, argv) => {
  const deepLink = findDeepLinkFromArgs(argv);
  if (deepLink) return deepLinks.dispatch(deepLink);
  showMainWindow();
});

app.whenReady().then(async () => {
  if (!lockAcquired) return;
  const recoveryRoot = app.getPath("userData");
  const hasPendingRecovery =
    existsSync(join(recoveryRoot, "local", "recovery-pending.json")) ||
    existsSync(join(recoveryRoot, "local", "recovery-install-intent.json"));
  const recoveryStaging = join(recoveryRoot, "local", "recovery-staging");
  let hasRecoveryPreview = false;
  try {
    hasRecoveryPreview =
      existsSync(recoveryStaging) &&
      readdirSync(recoveryStaging).some((name) =>
        /^local-recovery-stage-[a-z0-9_]{8,32}$/.test(name),
      );
  } catch {
    // The worker supplies a safe failure; never bypass an unreadable recovery
    // directory and accidentally open owners in an indeterminate state.
    hasRecoveryPreview = true;
  }
  if (hasPendingRecovery || hasRecoveryPreview) {
    // Reading locale metadata is safe; do not initialize/patch the settings
    // owner or open either SQLite owner until recovery has completed.
    await initializeDesktopI18n({
      preference: readDesktopSettingsSnapshot().uiLocalePreference,
      preferredLanguages: app.getPreferredSystemLanguages(),
    });
    try {
      if (connectedOnly) throw new Error("recovery.unavailable");
      if (allowMultiInstance) throw new Error("recovery.multiple_instances");
      const command = resolveLocalRecoveryCommand({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        cwd: process.cwd(),
      });
      if (hasPendingRecovery) {
        const recovered = await runLocalRecoveryCommand(command, {
          operation: "recover",
          user_data: recoveryRoot,
        });
        if (!recovered.ok) throw new Error(recovered.code);
        logDesktop(
          `Local recovery startup completed: ${String(recovered.result.state)}`,
        );
      }
      if (hasRecoveryPreview) {
        const discarded = await runLocalRecoveryCommand(command, {
          operation: "discard_previews",
          user_data: recoveryRoot,
        });
        if (!discarded.ok) throw new Error(discarded.code);
      }
    } catch {
      logDesktop("Local recovery startup blocked; owners remain closed.");
      await dialog.showMessageBox({
        type: "error",
        title: translateDesktopMessage("desktop:localRecovery.title"),
        message: translateDesktopMessage("desktop:localRecovery.blocked"),
        buttons: [translateDesktopMessage("desktop:startup.restart.closeApp")],
        noLink: true,
      });
      app.quit();
      return;
    }
  }
  const initialSettings = readDesktopSettingsSnapshot();
  const initialLocale = await initializeDesktopI18n({
    preference: initialSettings.uiLocalePreference,
    preferredLanguages: app.getPreferredSystemLanguages(),
  });
  if (
    initialSettings.uiLocalePreference !== initialLocale.preference ||
    initialSettings.resolvedUiLocale !== initialLocale.locale
  ) {
    await getDesktopSettingsStore().patchSettingsSnapshot({
      uiLocalePreference: initialLocale.preference,
      resolvedUiLocale: initialLocale.locale,
    });
  }

  // Older sidecar packages installed the browser PWA. Its previous entry
  // can otherwise intercept the very first navigation after an upgrade.
  if (app.isPackaged && rendererOrigin === PROD_URL) {
    await session.defaultSession.clearStorageData({
      origin: PROD_URL,
      storages: ["serviceworkers"],
    });
  }

  // protocol.handle uses defaultSession and is only valid after app readiness.
  localDictionaryCatalog = registerLocalDictionaryIpc({
    getMainWindow: () => mainWindow,
    assertTrustedIpcSender(event, channel) {
      if (ownersClosing) throw new Error("Desktop is shutting down");
      assertTrustedIpcSender(event, channel);
    },
  });
  backendTransport.register();
  protocol.handle(PODCAST_MEDIA_SCHEME, (request) =>
    podcastMediaTransport.respond(request),
  );
  registerLocalMediaProtocolHandler({
    isDesktopPathAllowed,
    logDesktop,
  });
  registerAudiobookDownloadProtocolHandler({
    getRootPath: () =>
      join(app.getPath("userData"), "downloads", "audiobooks-v1"),
    logDesktop,
  });
  protocol.handle(CACHED_COVER_PROTOCOL_SCHEME, (request) =>
    respondWithCachedCover(
      request,
      join(app.getPath("userData"), "cache", "client-media", "files"),
      new URL(resolveAppUrl()).origin,
    ),
  );
  registerProtocolClient(app, DESKTOP_PROTOCOL);
  applyAutoLaunchSetting();
  desktopTaskStore.restore();
  refreshApplicationMenu = () => {
    setupDesktopApplicationMenu({
      retryLoad: retryDesktopRuntimeLoad,
      sendRendererKey,
      getDesktopLogDir,
      getDesktopLogPath,
      checkForUpdatesFromMenu: desktopAutoUpdater.checkForUpdatesFromMenu,
    });
  };
  refreshApplicationMenu();
  trayManager.setupTray();

  const startupIssue = await startDesktopRuntime();
  if (!isQuitting && !localRecoveryInstalling) {
    createMainWindow(startupIssue);
  }

  // A cancelled shutdown must still leave Retry available after startup settles.
  openingFirstWindow = false;
  trayManager.rebuildTrayMenu();

  app.on("activate", () => {
    if (localRecoveryInstalling || isQuitting) return;
    showMainWindow();

    const settings = readDesktopSettingsSnapshot();
    if (settings.uiLocalePreference === "system") {
      const resolution = resolveUiLocale({
        preference: settings.uiLocalePreference,
        preferredLanguages: app.getPreferredSystemLanguages(),
      });
      if (settings.resolvedUiLocale !== resolution.locale) {
        void getDesktopSettingsStore().patchSettingsSnapshot({
          uiLocalePreference: resolution.preference,
          resolvedUiLocale: resolution.locale,
        });
      }
    }
  });

  if (!startupIssue) deepLinks.flush();
});

app.on("open-url", (event, url) => {
  event.preventDefault();
  deepLinks.dispatch(url);
});

app.on("window-all-closed", () => {
  if (localRecoveryInstalling) return;
  if (process.platform !== "darwin") {
    app.quit();
  }
});

async function installDesktopUpdate(
  signal: AbortSignal,
  installing: () => void,
  prepare: DesktopHandoff,
) {
  // Don't mark an already admitted restore as quitting: its confirmation and
  // installation have priority. On timeout leave the worker and owners alone.
  await localRecoveryController.waitForIdle();
  signal.throwIfAborted();
  if (
    isQuitting ||
    shutdownInProgress ||
    localRecoveryInstalling ||
    localRecoveryController.isBusy()
  )
    throw new Error("Desktop unavailable for installation");
  await shutdownDesktop({ signal, installing, prepare });
}

async function shutdownDesktop(update?: {
  signal: AbortSignal;
  installing: () => void;
  prepare: DesktopHandoff;
}) {
  shutdownInProgress = true;
  isQuitting = true;
  // An update may be cancelled by the OS. Keep an idle renderer session
  // attached, and refuse to interrupt work that started during the download.
  if (!update) {
    comicOcr?.disconnect();
    podcastTranscription?.disconnect();
  }
  let shutdownPhase = "recovery";
  let releaseSettings: (() => void) | undefined;
  const services = [
    managedDictionaryServiceController,
    managedBackendController,
  ];
  let stopped: typeof services = [];
  try {
    // Backup publication precedes worker exit/cleanup. Prevent both a new
    // recovery and a pending settings patch restarting owners behind us.
    await localRecoveryController.waitForIdle();
    releaseSettings = await desktopSettingsStore?.freezeWrites();
    if (update) {
      update.signal.throwIfAborted();
      if (
        desktopTaskStore.getSummary().running > 0 ||
        comicOcr?.isBusy() ||
        podcastTranscription?.isBusy() ||
        localRecoveryInstalling
      )
        throw new Error("Desktop is busy");
    }
    ownersClosing = true;
    syncContextInspectorRuntime();
    shutdownPhase = "services";
    const results = await Promise.allSettled(
      services.map((service) => service.stopForRecovery()),
    );
    stopped = services.filter(
      (service, index) =>
        results[index].status === "fulfilled" && !service.isActive(),
    );
    if (stopped.length !== services.length)
      throw new Error("Unconfirmed service shutdown");
    shutdownPhase = "profile";
    desktopProfileStore?.closeForRecovery();
    desktopProfileStore = null;
    await desktopLocalDataStore?.then((store) => store.close());
    desktopLocalDataStore = null;
    shutdownPhase = "cache";
    await desktopClientCacheStore?.then((store) => store.close());
    desktopClientCacheStore = null;
    await desktopMediaCacheStore?.then((store) => store.close());
    desktopMediaCacheStore = null;
    await localDictionaryCatalog?.close();
    shutdownPhase = "handoff";
    // Only release the quit fence after the OS accepts the handoff. While
    // PolicyKit or Squirrel is pending, a second Quit must not kill the owner.
    if (update) {
      if (desktopTaskStore.getSummary().running > 0)
        throw new Error("Desktop is busy");
      update.signal.throwIfAborted();
      // Check the authorization expiry at the actual handoff, after draining.
      update.installing();
      const restart = await update.prepare();
      shutdownComplete = true;
      await restart();
    } else {
      shutdownComplete = true;
      app.quit();
    }
  } catch (error) {
    shutdownComplete = false;
    const resumeInspector = ownersClosing;
    // Local-Only startup must be able to reopen its profile before relaunching
    // the bundled backend. Keep settings, recovery and quit fenced until ready.
    ownersClosing = false;
    let startupIssue: StartupIssue | undefined;
    logDesktop(
      `Desktop shutdown deferred: phase=${shutdownPhase} error=${error instanceof Error ? error.name : "unknown"}`,
    );
    try {
      // Never relaunch an unconfirmed owner. If only one stop succeeded, the
      // other service must still be usable after a failed installation.
      if (update) {
        for (const service of stopped) {
          const issue = await service.startIfNeeded();
          startupIssue ??= issue;
        }
      }
    } finally {
      releaseSettings?.();
      shutdownInProgress = false;
      isQuitting = false;
      trayManager.rebuildTrayMenu();
      localDictionaryCatalog?.resume();
      if (resumeInspector) syncContextInspectorRuntime();
    }
    if (update) {
      if (startupIssue && mainWindow && !mainWindow.isDestroyed())
        await showStartupIssue(mainWindow, startupIssue);
      else deepLinks.flush();
      throw error;
    }
    // Stay alive on an unconfirmed stop. A second quit can retry; never open
    // a fresh app instance while an old writer might still be running.
    const choice = await dialog.showMessageBox({
      type: "error",
      title: translateDesktopMessage("desktop:shutdown.title"),
      message: translateDesktopMessage("desktop:shutdown.message"),
      buttons: [
        translateDesktopMessage("desktop:shutdown.retry"),
        translateDesktopMessage("desktop:localRecovery.cancel"),
      ],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response === 0) app.quit();
  }
}

app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  // Electron does not await async event handlers. Hold quit explicitly.
  event.preventDefault();
  if (shutdownInProgress) return;
  desktopAutoUpdater.disconnect();
  void shutdownDesktop();
});

app.once("will-quit", () => {
  packagedWeb?.close();
  contextInspectorController.dispose();
});

app.on("child-process-gone", (_event, details) => {
  logDesktop(
    `Child process gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`,
  );
});

process.on("uncaughtException", (error) => {
  logDesktop(`Uncaught exception: ${error.stack || error.message}`);
  void promptRelaunch();
});

process.on("unhandledRejection", (reason) => {
  const message =
    reason instanceof Error ? reason.stack || reason.message : String(reason);
  logDesktop(`Unhandled rejection: ${message}`);
});
