import {
  Notification,
  dialog,
  Menu,
  Tray,
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  nativeImage,
  shell,
  type NativeImage,
  type Rectangle,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type BrowserWindowConstructorOptions,
  type OpenDialogOptions,
} from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { release as osRelease } from "node:os";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  appendFile as appendFileAsync,
  readFile as readFileAsync,
  mkdir as mkdirAsync,
  readdir as readdirAsync,
  rename as renameAsync,
  rm as rmAsync,
  stat as statAsync,
  unlink as unlinkAsync,
  writeFile as writeFileAsync,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import electronUpdater from "electron-updater";
import {
  IPC_CHANNELS,
  type DesktopTaskCategory,
  type DesktopTaskInput,
  type DesktopTaskRecord,
  type DesktopTaskStatus,
  type DesktopNotificationRequest,
  type DesktopTaskSummary,
  type DialogFileFilter,
  type NativePathName,
  type OpenDirectoryDialogRequest,
  type OpenFileDialogRequest,
  type PickFileDialogRequest,
  type RuntimeInfo,
  type SaveFileDialogRequest,
  type SaveFileToPathResult,
  type SaveFileToPathRequest,
  type WriteTextFileRequest,
} from "../shared/ipc";

const { autoUpdater } = electronUpdater;

const DEV_URL = "http://127.0.0.1:5173";
const PROD_URL = "http://127.0.0.1:8000";
const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/api/performance";

type BackendMode = "external" | "managed" | "sidecar" | "off";

type StartupIssue = {
  title: string;
  message: string;
  detail: string;
};

const DESKTOP_PROTOCOL = "lumoralingo";

let mainWindow: BrowserWindow | null = null;
let managedBackendProcess: ChildProcess | null = null;
let smokeExitScheduled = false;
let updateCheckInProgress = false;
let tray: Tray | null = null;
let isQuitting = false;
let desktopTaskSummary: DesktopTaskSummary = { running: 0, failed: 0 };
let desktopTasks = new Map<string, DesktopTaskRecord>();
let logWriteChain: Promise<void> = Promise.resolve();
let persistDesktopTasksTimer: ReturnType<typeof setTimeout> | null = null;
let logWriteCount = 0;

const LOG_ROTATION_MAX_BYTES = 5 * 1024 * 1024;
const LOG_ROTATION_CHECK_INTERVAL = 200;
const WINDOW_CORNER_RADIUS = 6;

function getConfiguredExternalOrigins(): Set<string> | null {
  const raw = process.env.LUMORALINGO_DESKTOP_EXTERNAL_ORIGINS;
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

function getDesktopIconsDir(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, "icons");
  }
  return join(app.getAppPath(), "assets", "icons");
}

function getDesktopIconCandidates(fileName: string): string[] {
  return [
    join(getDesktopIconsDir(), fileName),
    join(app.getAppPath(), "assets", "icons", fileName),
    join(process.cwd(), "apps", "desktop", "assets", "icons", fileName),
  ];
}

function resolveDesktopIconPath(fileName: string): string | null {
  for (const candidate of getDesktopIconCandidates(fileName)) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolvePreloadPath(): string {
  const candidates = [
    join(__dirname, "../preload/index.js"),
    join(__dirname, "../preload/index.mjs"),
    join(__dirname, "../preload/index.cjs"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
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

function getDesktopLogPath(): string {
  return join(app.getPath("userData"), "logs", "desktop-main.log");
}

function getDesktopLogDir(): string {
  return join(app.getPath("userData"), "logs");
}

function getDesktopLogBackupPath(): string {
  return join(getDesktopLogDir(), "desktop-main.log.1");
}

function getDesktopSettingsPath(): string {
  return join(app.getPath("userData"), "desktop-settings.json");
}

function readDesktopSettingsSnapshot(): Record<string, unknown> | null {
  try {
    const settingsPath = getDesktopSettingsPath();
    if (!existsSync(settingsPath)) {
      return null;
    }

    const raw = readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return null;
    }
    return parsed;
  } catch (error) {
    logDesktop(
      `Failed to read desktop settings snapshot: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function getManagedBackendEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const snapshot = readDesktopSettingsSnapshot();
  const contentDownloadDir = normalizeContentDownloadDirFromSettings(snapshot);
  if (contentDownloadDir) {
    env.CONTENT_DOWNLOAD_DIR = contentDownloadDir;
    env.LOCAL_AUDIOBOOK_LIBRARY_DIR = join(contentDownloadDir, "audiobooks");
  }
  return env;
}

function getDesktopTasksPath(): string {
  return join(app.getPath("userData"), "desktop-tasks.json");
}

function normalizeFsPath(filePath: string): string {
  const resolvedPath = resolve(filePath);
  return process.platform === "win32"
    ? resolvedPath.toLowerCase()
    : resolvedPath;
}

function isPathWithin(rootPath: string, targetPath: string): boolean {
  if (rootPath === targetPath) {
    return true;
  }

  const rel = relative(rootPath, targetPath);
  if (!rel) {
    return true;
  }

  return !rel.startsWith("..") && !isAbsolute(rel);
}

function getAllowedPathRoots(): string[] {
  const names: Array<NativePathName | "userData"> = [
    "downloads",
    "documents",
    "desktop",
    "temp",
    "userData",
  ];

  const roots = new Set<string>();
  for (const name of names) {
    try {
      const rootPath = app.getPath(name);
      if (!rootPath) {
        continue;
      }
      roots.add(normalizeFsPath(rootPath));
    } catch {
      // Ignore unavailable path roots.
    }
  }

  return Array.from(roots);
}

function isDesktopPathAllowed(targetPath: string): boolean {
  const trimmed = targetPath.trim();
  if (!trimmed || !isAbsolute(trimmed)) {
    return false;
  }

  const normalizedTargetPath = normalizeFsPath(trimmed);
  for (const rootPath of getAllowedPathRoots()) {
    if (isPathWithin(rootPath, normalizedTargetPath)) {
      return true;
    }
  }

  return false;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
}

function sanitizeTaskStatus(value: unknown): DesktopTaskStatus | null {
  if (value === "in_progress" || value === "error" || value === "done") {
    return value;
  }
  return null;
}

function sanitizeTaskCategory(value: unknown): DesktopTaskCategory | null {
  if (value === "download" || value === "transcript") {
    return value;
  }
  return null;
}

function sanitizeTaskInput(raw: unknown): DesktopTaskInput | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const detail = typeof raw.detail === "string" ? raw.detail.trim() : "";
  const category = sanitizeTaskCategory(raw.category);
  const status = sanitizeTaskStatus(raw.status);

  if (!id || !title || !category || !status) {
    return null;
  }

  return {
    id,
    title: title.slice(0, 200),
    category,
    status,
    detail: detail.slice(0, 200),
  };
}

function toTaskRecord(input: DesktopTaskInput): DesktopTaskRecord {
  return {
    ...input,
    updatedAt: new Date().toISOString(),
  };
}

function shouldEnableAutoUpdate(): boolean {
  return (
    app.isPackaged && parseBool(process.env.LUMORALINGO_DESKTOP_AUTO_UPDATE)
  );
}

function shouldEnableTray(): boolean {
  if (
    !Object.prototype.hasOwnProperty.call(
      process.env,
      "LUMORALINGO_DESKTOP_TRAY",
    )
  ) {
    return true;
  }
  return parseBool(process.env.LUMORALINGO_DESKTOP_TRAY);
}

function getAutoUpdateFeedUrl(): string | null {
  const value = process.env.LUMORALINGO_DESKTOP_AUTO_UPDATE_FEED_URL;
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function applyAutoLaunchSetting(): void {
  if (process.platform !== "win32" && process.platform !== "darwin") {
    return;
  }

  if (
    !Object.prototype.hasOwnProperty.call(
      process.env,
      "LUMORALINGO_DESKTOP_AUTO_LAUNCH",
    )
  ) {
    return;
  }

  const openAtLogin = parseBool(process.env.LUMORALINGO_DESKTOP_AUTO_LAUNCH);
  app.setLoginItemSettings({ openAtLogin });
  logDesktop(`Auto-launch setting applied: ${openAtLogin}`);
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

function getOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function isTrustedIpcSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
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

function getBackendHealthUrl(): string {
  return (
    process.env.LUMORALINGO_DESKTOP_BACKEND_HEALTH_URL ||
    DEFAULT_BACKEND_HEALTH_URL
  );
}

function getDefaultBackendMode(): BackendMode {
  return app.isPackaged ? "sidecar" : "external";
}

function parseBackendMode(value: string | undefined): BackendMode {
  const normalized = (value || "").toLowerCase();
  switch (normalized) {
    case "external":
    case "managed":
    case "sidecar":
    case "off":
      return normalized as BackendMode;
    default:
      return getDefaultBackendMode();
  }
}

function getBackendMode(): BackendMode {
  if (process.env.LUMORALINGO_DESKTOP_MANAGED_BACKEND) {
    return parseBool(process.env.LUMORALINGO_DESKTOP_MANAGED_BACKEND)
      ? "managed"
      : "external";
  }
  return parseBackendMode(process.env.LUMORALINGO_DESKTOP_BACKEND_MODE);
}

function getBundledBackendCommand(): string | null {
  const override = process.env.LUMORALINGO_DESKTOP_BACKEND_SIDECAR_CMD;
  if (override) {
    return override;
  }

  const candidates =
    process.platform === "win32"
      ? [
          join(process.resourcesPath, "backend", "lumoralingo-backend.exe"),
          join(process.resourcesPath, "backend", "start-backend.cmd"),
        ]
      : [
          join(process.resourcesPath, "backend", "lumoralingo-backend"),
          join(process.resourcesPath, "backend", "start-backend.sh"),
        ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function getManagedBackendCommand(): string {
  if (process.env.LUMORALINGO_DESKTOP_BACKEND_CMD) {
    return process.env.LUMORALINGO_DESKTOP_BACKEND_CMD;
  }
  return "uv run python -m app.main";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  const value = process.env.LUMORALINGO_DESKTOP_SMOKE_TEST_EXIT_AFTER_LOAD_MS;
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

function logManagedBackendChunk(prefix: string, chunk: Buffer | string): void {
  const text = chunk.toString().replace(/\r\n/g, "\n").trim();
  if (!text) {
    return;
  }

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) {
      logDesktop(`${prefix} ${trimmed}`);
    }
  }
}

function attachManagedBackendLogging(processRef: ChildProcess): void {
  processRef.stdout?.on("data", (chunk: Buffer | string) => {
    logManagedBackendChunk("[backend:stdout]", chunk);
  });
  processRef.stderr?.on("data", (chunk: Buffer | string) => {
    logManagedBackendChunk("[backend:stderr]", chunk);
  });
}

async function waitForBackendReady(retries = 30): Promise<boolean> {
  const healthUrl = getBackendHealthUrl();
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(healthUrl, { method: "GET" });
      if (response.ok) {
        logDesktop(`Backend health check passed: ${healthUrl}`);
        return true;
      }
      logDesktop(
        `Backend health probe failed (attempt ${attempt}/${retries}) status=${response.status}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logDesktop(
        `Backend health probe error (attempt ${attempt}/${retries}) ${message}`,
      );
    }
    await wait(1000);
  }

  return false;
}

function getBackendCommandForMode(mode: BackendMode): string | null {
  if (mode === "managed") {
    return getManagedBackendCommand();
  }
  if (mode === "sidecar") {
    return getBundledBackendCommand();
  }
  return null;
}

async function startManagedBackendIfNeeded(): Promise<
  StartupIssue | undefined
> {
  const mode = getBackendMode();
  if (mode === "off" || mode === "external") {
    logDesktop(`Backend mode is '${mode}', skipping managed startup.`);
    return undefined;
  }

  if (managedBackendProcess) {
    return undefined;
  }

  const command = getBackendCommandForMode(mode);
  if (!command) {
    logDesktop(
      `Backend mode '${mode}' selected, but no launch command resolved.`,
    );
    return {
      title: "Backend launcher missing",
      message: `Backend mode '${mode}' is enabled, but no launcher command was resolved.`,
      detail:
        "Provide a sidecar backend binary/script in resources/backend or set LUMORALINGO_DESKTOP_BACKEND_SIDECAR_CMD.",
    };
  }

  logDesktop(`Starting managed backend process: ${command}`);

  managedBackendProcess = spawn(command, {
    shell: true,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: "pipe",
    env: getManagedBackendEnv(),
  });
  attachManagedBackendLogging(managedBackendProcess);

  managedBackendProcess.on("exit", (code, signal) => {
    logDesktop(
      `Managed backend exited code=${code ?? "null"} signal=${signal ?? "null"}`,
    );
    managedBackendProcess = null;
  });

  managedBackendProcess.on("error", (error) => {
    logDesktop(`Managed backend spawn error: ${error.message}`);
  });

  const ready = await waitForBackendReady();
  if (!ready) {
    logDesktop("Managed backend did not become ready within timeout.");
    await stopManagedBackend();
    return {
      title: "Backend startup timeout",
      message:
        "Backend process started but readiness probe did not pass in time.",
      detail: `Probe URL: ${getBackendHealthUrl()}`,
    };
  }

  return undefined;
}

async function stopManagedBackend(): Promise<void> {
  const processRef = managedBackendProcess;
  if (!processRef || processRef.killed) {
    managedBackendProcess = null;
    return;
  }

  logDesktop("Stopping managed backend process.");

  const pid = processRef.pid;
  if (pid && process.platform === "win32") {
    await new Promise<void>((resolveKill) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        windowsHide: true,
      });
      killer.once("error", () => {
        resolveKill();
      });
      killer.once("exit", () => {
        resolveKill();
      });
    });
    managedBackendProcess = null;
    return;
  }

  if (pid && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGTERM");
      managedBackendProcess = null;
      return;
    } catch {
      // Fallback to direct kill.
    }
  }

  processRef.kill("SIGTERM");
  managedBackendProcess = null;
}

function normalizeContentDownloadDirFromSettings(
  settings: Record<string, unknown> | null,
): string {
  const raw = settings?.desktopContentDownloadDir;
  if (typeof raw !== "string") {
    return "";
  }
  return raw.trim();
}

async function applyManagedBackendSettingsChange(
  previousSettings: Record<string, unknown> | null,
  nextSettings: Record<string, unknown>,
): Promise<void> {
  const previousDir = normalizeContentDownloadDirFromSettings(previousSettings);
  const nextDir = normalizeContentDownloadDirFromSettings(nextSettings);
  if (previousDir === nextDir) {
    return;
  }

  const mode = getBackendMode();
  if (mode === "off" || mode === "external") {
    return;
  }

  logDesktop(
    `Content settings changed. Reloading managed backend (${mode}) to apply updated content directories.`,
  );
  await stopManagedBackend();
  const startupIssue = await startManagedBackendIfNeeded();
  if (startupIssue) {
    logDesktop(
      `Managed backend restart after settings update failed: ${startupIssue.title} - ${startupIssue.message}`,
    );
  }
}

function resolveAppUrl() {
  if (process.env.LUMORALINGO_DESKTOP_WEB_URL) {
    return process.env.LUMORALINGO_DESKTOP_WEB_URL;
  }
  return app.isPackaged ? PROD_URL : DEV_URL;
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
  return {
    platform: process.platform,
    appVersion: app.getVersion(),
    backendMode: getBackendMode(),
    appUrl: resolveAppUrl(),
    logPath: getDesktopLogPath(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeFileFilters(filters: unknown): DialogFileFilter[] | undefined {
  if (!Array.isArray(filters)) {
    return undefined;
  }

  const valid: DialogFileFilter[] = [];
  for (const filter of filters) {
    if (!isRecord(filter)) {
      continue;
    }

    const name = typeof filter.name === "string" ? filter.name.trim() : "";
    const extensions = Array.isArray(filter.extensions)
      ? filter.extensions
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim().replace(/^\./, ""))
          .filter((item) => item.length > 0)
      : [];

    if (!name || extensions.length === 0) {
      continue;
    }

    valid.push({ name, extensions });
  }

  return valid.length > 0 ? valid : undefined;
}

function sanitizeOpenFileDialogRequest(raw: unknown): OpenFileDialogRequest {
  if (!isRecord(raw)) {
    return {};
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
    multiSelections: raw.multiSelections === true,
    filters: sanitizeFileFilters(raw.filters),
  };
}

function sanitizeOpenDirectoryDialogRequest(
  raw: unknown,
): OpenDirectoryDialogRequest {
  if (!isRecord(raw)) {
    return {};
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
  };
}

function sanitizePickFileDialogRequest(raw: unknown): PickFileDialogRequest {
  if (!isRecord(raw)) {
    return {};
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
    filters: sanitizeFileFilters(raw.filters),
  };
}

function sanitizeSaveFileDialogRequest(
  raw: unknown,
): SaveFileDialogRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const dataBase64 =
    typeof raw.dataBase64 === "string" ? raw.dataBase64.trim() : "";
  if (!dataBase64) {
    return null;
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
    defaultFileName:
      typeof raw.defaultFileName === "string" ? raw.defaultFileName : undefined,
    filters: sanitizeFileFilters(raw.filters),
    dataBase64,
  };
}

function sanitizeSaveFileToPathRequest(
  raw: unknown,
): SaveFileToPathRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const directoryPath =
    typeof raw.directoryPath === "string" ? raw.directoryPath.trim() : "";
  const fileName = typeof raw.fileName === "string" ? raw.fileName.trim() : "";
  const dataBase64 =
    typeof raw.dataBase64 === "string" ? raw.dataBase64.trim() : "";

  if (!directoryPath || !fileName || !dataBase64) {
    return null;
  }

  return {
    directoryPath,
    fileName,
    dataBase64,
  };
}

function sanitizeWriteTextFileRequest(
  raw: unknown,
): WriteTextFileRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const filePath = typeof raw.filePath === "string" ? raw.filePath.trim() : "";
  const content = typeof raw.content === "string" ? raw.content : "";

  if (!filePath) {
    return null;
  }

  return { filePath, content };
}

function createSafeFileName(fileName: string): string {
  return fileName
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitFileName(fileName: string): { base: string; ext: string } {
  const idx = fileName.lastIndexOf(".");
  if (idx <= 0 || idx === fileName.length - 1) {
    return { base: fileName, ext: "" };
  }
  return {
    base: fileName.slice(0, idx),
    ext: fileName.slice(idx),
  };
}

function resolveUniqueFilePath(
  directoryPath: string,
  fileName: string,
): string {
  const sanitized = createSafeFileName(fileName) || "export.bin";
  const { base, ext } = splitFileName(sanitized);
  let attempt = 0;

  while (attempt < 10000) {
    const candidateName =
      attempt === 0 ? `${base}${ext}` : `${base} (${attempt})${ext}`;
    const candidatePath = join(directoryPath, candidateName);
    if (!existsSync(candidatePath)) {
      return candidatePath;
    }
    attempt += 1;
  }

  return join(directoryPath, `${base}-${Date.now()}${ext}`);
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

function isValidNativePathName(value: unknown): value is NativePathName {
  if (typeof value !== "string") {
    return false;
  }
  return [
    "home",
    "downloads",
    "documents",
    "desktop",
    "temp",
    "appData",
  ].includes(value);
}

function normalizeDeepLinkToAppUrl(rawDeepLink: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawDeepLink);
  } catch {
    return null;
  }

  if (parsed.protocol !== `${DESKTOP_PROTOCOL}:`) {
    return null;
  }

  const host = parsed.hostname ? `/${parsed.hostname}` : "";
  const path = parsed.pathname || "";
  const suffix = `${host}${path}${parsed.search}${parsed.hash}`;
  const base = resolveAppUrl().replace(/\/$/, "");
  return `${base}${suffix}`;
}

function findDeepLinkFromArgs(argv: string[]): string | null {
  for (const arg of argv) {
    if (arg.startsWith(`${DESKTOP_PROTOCOL}://`)) {
      return arg;
    }
  }
  return null;
}

async function handleDeepLink(rawDeepLink: string): Promise<void> {
  const targetUrl = normalizeDeepLinkToAppUrl(rawDeepLink);
  if (!targetUrl) {
    return;
  }

  logDesktop(`Handling deep link: ${rawDeepLink} -> ${targetUrl}`);

  if (!mainWindow) {
    createMainWindow();
  }

  if (!mainWindow) {
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();

  await mainWindow.loadURL(targetUrl);
}

function registerProtocolClient(): void {
  if (!app.isPackaged && process.platform === "win32") {
    app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL, process.execPath, [
      process.argv[1],
    ]);
    return;
  }

  app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL);
}

function buildAppMenuTemplate(): MenuItemConstructorOptions[] {
  const isMac = process.platform === "darwin";

  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [{ role: "about" }, { type: "separator" }, { role: "quit" }],
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        {
          label: "Retry Load",
          accelerator: "CmdOrCtrl+R",
          click: () => {
            if (mainWindow) {
              void loadWindowUrl(mainWindow);
            }
          },
        },
        {
          label: "Toggle Play/Pause",
          accelerator: "MediaPlayPause",
          click: () => {
            sendRendererKey("Space");
          },
        },
        {
          label: "Previous Sentence",
          accelerator: "Alt+Up",
          click: () => {
            sendRendererKey("k");
          },
        },
        {
          label: "Next Sentence",
          accelerator: "Alt+Down",
          click: () => {
            sendRendererKey("j");
          },
        },
        {
          label: "Open Log Folder",
          accelerator: "CmdOrCtrl+Shift+L",
          click: async () => {
            await shell.openPath(getDesktopLogDir());
          },
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "Open Desktop Log File",
          click: async () => {
            await shell.openPath(getDesktopLogPath());
          },
        },
        {
          label: "Check for Updates",
          click: () => {
            void checkForUpdatesFromMenu();
          },
        },
      ],
    },
  );

  return template;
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

async function checkForUpdatesFromMenu(): Promise<void> {
  if (!shouldEnableAutoUpdate()) {
    await dialog.showMessageBox({
      type: "info",
      title: "Auto Update Disabled",
      message:
        "Auto-update is not enabled. Set LUMORALINGO_DESKTOP_AUTO_UPDATE=true in packaged runtime to activate update checks.",
    });
    return;
  }

  if (updateCheckInProgress) {
    return;
  }

  updateCheckInProgress = true;
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logDesktop(`Auto-update check failed: ${message}`);
    await dialog.showMessageBox({
      type: "error",
      title: "Update Check Failed",
      message: message,
    });
  } finally {
    updateCheckInProgress = false;
  }
}

function setupAutoUpdater(): void {
  if (!shouldEnableAutoUpdate()) {
    logDesktop("Auto-update disabled.");
    return;
  }

  const feedUrl = getAutoUpdateFeedUrl();
  if (feedUrl) {
    autoUpdater.setFeedURL({
      provider: "generic",
      url: feedUrl,
    });
    logDesktop(`Auto-update feed URL set: ${feedUrl}`);
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("checking-for-update", () => {
    logDesktop("Auto-updater: checking for updates.");
  });

  autoUpdater.on("update-available", (info) => {
    logDesktop(`Auto-updater: update available ${info.version}`);
    void dialog.showMessageBox({
      type: "info",
      title: "Update Available",
      message: `Version ${info.version} is available and downloading in background.`,
    });
  });

  autoUpdater.on("update-not-available", (info) => {
    logDesktop(`Auto-updater: no updates, current ${info.version}`);
  });

  autoUpdater.on("error", (error) => {
    logDesktop(`Auto-updater error: ${error?.message || String(error)}`);
  });

  autoUpdater.on("update-downloaded", (info) => {
    logDesktop(`Auto-updater: update downloaded ${info.version}`);
    void dialog.showMessageBox({
      type: "info",
      title: "Update Ready",
      message:
        "An update has been downloaded. It will be applied when the app exits.",
    });
  });

  void autoUpdater.checkForUpdates();
}

function createFallbackTrayIcon() {
  const trayPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAPklEQVR42mNgoAbgton9Tw4epAb8+PUHjNEVYxOnrQHoiskyAFkDWV7AxSYpDHC5iKRApNgAkrwwRJMyJQAAkcScbHCNwLAAAAAASUVORK5CYII=";
  return nativeImage.createFromDataURL(
    `data:image/png;base64,${trayPngBase64}`,
  );
}

function normalizeTrayIcon(icon: NativeImage): NativeImage {
  if (icon.isEmpty()) {
    return createFallbackTrayIcon();
  }

  const targetSize = process.platform === "darwin" ? 18 : 16;
  const resized = icon.resize({
    width: targetSize,
    height: targetSize,
    quality: "best",
  });

  const pngBuffer = resized.toPNG();
  if (pngBuffer.length > 0) {
    const rasterIcon = nativeImage.createFromBuffer(pngBuffer);
    if (!rasterIcon.isEmpty()) {
      return rasterIcon;
    }
  }

  return resized;
}

function resolveFirstAvailableIcon(
  fileNames: string[],
): ReturnType<typeof loadDesktopIcon> {
  for (const fileName of fileNames) {
    const icon = loadDesktopIcon(fileName);
    if (icon && !icon.isEmpty()) {
      return icon;
    }
  }
  return null;
}

function resolveTrayIcon() {
  const icon = resolveFirstAvailableIcon([
    "tray-icon.png",
    "tray-icon.ico",
    "tray-icon.svg",
    "app-icon.png",
    "app-icon.ico",
    "app-icon.svg",
  ]);

  if (icon) {
    return normalizeTrayIcon(icon);
  }

  const processIcon = nativeImage.createFromPath(process.execPath);
  if (!processIcon.isEmpty()) {
    return normalizeTrayIcon(processIcon);
  }

  return normalizeTrayIcon(createFallbackTrayIcon());
}

async function persistDesktopTasksNow(): Promise<void> {
  try {
    await mkdirAsync(app.getPath("userData"), { recursive: true });
    const payload = Array.from(desktopTasks.values());
    await writeFileAsync(
      getDesktopTasksPath(),
      JSON.stringify(payload, null, 2),
      "utf8",
    );
  } catch (error) {
    logDesktop(
      `Failed to persist desktop tasks: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function persistDesktopTasks(): void {
  if (persistDesktopTasksTimer) {
    clearTimeout(persistDesktopTasksTimer);
  }

  persistDesktopTasksTimer = setTimeout(() => {
    persistDesktopTasksTimer = null;
    void persistDesktopTasksNow();
  }, 120);
}

function restoreDesktopTasks(): void {
  try {
    const taskPath = getDesktopTasksPath();
    if (!existsSync(taskPath)) {
      desktopTasks = new Map<string, DesktopTaskRecord>();
      return;
    }

    const raw = readFileSync(taskPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      desktopTasks = new Map<string, DesktopTaskRecord>();
      return;
    }

    const next = new Map<string, DesktopTaskRecord>();
    for (const item of parsed) {
      const sanitized = sanitizeTaskInput(item);
      if (!sanitized) {
        continue;
      }
      const updatedAt =
        typeof item?.updatedAt === "string" && item.updatedAt.trim()
          ? item.updatedAt
          : new Date().toISOString();
      next.set(sanitized.id, {
        ...sanitized,
        updatedAt,
      });
    }
    desktopTasks = next;
  } catch (error) {
    logDesktop(
      `Failed to restore desktop tasks: ${error instanceof Error ? error.message : String(error)}`,
    );
    desktopTasks = new Map<string, DesktopTaskRecord>();
  }
}

function recomputeDesktopTaskSummary(): void {
  let running = 0;
  let failed = 0;

  for (const task of desktopTasks.values()) {
    if (task.status === "in_progress") {
      running += 1;
    } else if (task.status === "error") {
      failed += 1;
    }
  }

  desktopTaskSummary = { running, failed };
}

function rebuildTrayMenu(): void {
  if (!tray) {
    return;
  }

  tray.setToolTip(
    `LumoraLingo (${desktopTaskSummary.running} running, ${desktopTaskSummary.failed} failed)`,
  );

  const menu = Menu.buildFromTemplate([
    {
      label: `Tasks: ${desktopTaskSummary.running} running, ${desktopTaskSummary.failed} failed`,
      enabled: false,
    },
    { type: "separator" },
    {
      label: "Show App",
      click: () => {
        if (!mainWindow) {
          createMainWindow();
          return;
        }
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      label: "Open Task Center",
      click: () => {
        if (!mainWindow) {
          createMainWindow();
          return;
        }

        const base = resolveAppUrl().replace(/\/$/, "");
        void mainWindow.loadURL(`${base}/podcast/downloads`);
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      label: "Retry Load",
      click: () => {
        if (mainWindow) {
          void loadWindowUrl(mainWindow);
        }
      },
    },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

function setupTray(): void {
  if (!shouldEnableTray() || tray) {
    return;
  }

  const trayIcon = resolveTrayIcon();
  if (process.platform === "darwin") {
    trayIcon.setTemplateImage(true);
  }

  tray = new Tray(trayIcon);
  tray.setToolTip("LumoraLingo");
  rebuildTrayMenu();
  tray.on("double-click", () => {
    if (!mainWindow) {
      createMainWindow();
      return;
    }
    mainWindow.show();
    mainWindow.focus();
  });
}

function setupApplicationMenu(): void {
  const menu = Menu.buildFromTemplate(buildAppMenuTemplate());
  Menu.setApplicationMenu(menu);
}

async function promptRelaunch(title: string, detail: string): Promise<void> {
  const response = await dialog.showMessageBox({
    type: "error",
    title,
    message: "Desktop runtime encountered a failure.",
    detail,
    buttons: ["Relaunch", "Close"],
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
    void promptRelaunch(
      "Renderer Process Exited",
      `Reason: ${details.reason}\nExit code: ${details.exitCode}\nLog: ${getDesktopLogPath()}`,
    );
  });

  win.on("unresponsive", () => {
    logDesktop("Window became unresponsive.");
  });
}

async function showStartupIssue(win: BrowserWindow, issue: StartupIssue) {
  logDesktop(`Showing startup diagnostics: ${issue.title}`);
  await win.loadFile(join(__dirname, "../renderer/index.html"), {
    query: {
      title: issue.title,
      message: issue.message,
      detail: issue.detail,
      appUrl: resolveAppUrl(),
      backendMode: getBackendMode(),
      healthUrl: getBackendHealthUrl(),
      logPath: getDesktopLogPath(),
    },
  });
}

async function loadWindowUrl(win: BrowserWindow, retries = 30) {
  const url = resolveAppUrl();
  try {
    logDesktop(`Loading app URL: ${url}`);
    await win.loadURL(url);
    scheduleSmokeExitIfNeeded();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logDesktop(`Failed to load URL ${url}: ${message}`);
    if (retries <= 0) {
      await showStartupIssue(win, {
        title: "Web app unreachable",
        message:
          "Could not connect to the web app after repeated retries. Check backend/web services and retry.",
        detail: `Target URL: ${url}`,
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
      return;
    }
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });
}

const DESKTOP_SCROLLBAR_CSS = `
  :root {
    --lumoralingo-shell-radius: 8px;
    --lumoralingo-titlebar-height: env(titlebar-area-height, 0px);
    --lumoralingo-titlebar-bg-start: color-mix(in srgb, var(--color-bg-elevated, #ffffff) 84%, var(--color-bg-surface, #f9fafb) 16%);
    --lumoralingo-titlebar-bg-end: color-mix(in srgb, var(--color-bg-surface, #f9fafb) 78%, var(--color-bg-subtle, #eef1f5) 22%);
    --lumoralingo-titlebar-glow-primary: rgb(var(--color-accent-primary-rgb, 28 28 30) / 0.045);
    --lumoralingo-titlebar-border: rgb(var(--color-border-default-rgb, 221 225 231) / 0.92);
    --lumoralingo-titlebar-text: var(--color-text-primary, #1b1f24);
    --lumoralingo-titlebar-btn-hover: rgb(var(--color-accent-primary-rgb, 28 28 30) / 0.08);
    --lumoralingo-titlebar-btn-border: rgb(var(--color-border-hover-rgb, 27 31 36) / 0.18);
    --lumoralingo-titlebar-btn-color: color-mix(in srgb, var(--color-text-secondary, #4b5563) 82%, var(--color-text-primary, #1b1f24) 18%);
  }

  html {
    height: 100%;
    overflow: hidden;
    background: var(--color-bg-surface, #0a0f0d);
  }

  body {
    margin: 0;
    height: 100%;
    overflow: hidden;
    padding-top: 0;
    background: var(--color-bg-surface, #0a0f0d);
  }

  #root {
    position: fixed;
    top: var(--lumoralingo-titlebar-height);
    right: 0;
    bottom: 0;
    left: 0;
    min-height: 0;
    overflow: hidden;
  }

  .h-safe-viewport,
  .h-screen {
    height: 100%;
  }

  .min-h-screen {
    min-height: 100%;
  }

  #lumoralingo-desktop-shell-titlebar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: var(--lumoralingo-titlebar-height);
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 8px;
    padding: 0 6px 0 12px;
    background:
      radial-gradient(circle at 18% -60%, var(--lumoralingo-titlebar-glow-primary), transparent 56%),
      linear-gradient(180deg, var(--lumoralingo-titlebar-bg-start), var(--lumoralingo-titlebar-bg-end));
    border-bottom: 1px solid var(--lumoralingo-titlebar-border);
    border-radius: 0;
    box-shadow: inset 0 -1px 0 rgb(var(--color-border-subtle-rgb, 232 235 240) / 0.45);
    backdrop-filter: blur(6px);
    -webkit-user-select: none;
    user-select: none;
    z-index: 2147483000;
  }

  #lumoralingo-desktop-shell-drag {
    -webkit-app-region: drag;
    display: flex;
    align-items: center;
    min-width: 220px;
    height: 100%;
    color: var(--lumoralingo-titlebar-text);
    font-family: "Avenir Next", "Segoe UI", "Noto Sans", sans-serif;
    font-size: 12px;
    letter-spacing: 0.02em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    padding-left: 2px;
    opacity: 0.86;
  }

  #lumoralingo-desktop-shell-controls {
    -webkit-app-region: no-drag;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    padding-right: 2px;
  }

  .lumoralingo-desktop-shell-btn {
    -webkit-app-region: no-drag;
    width: 34px;
    height: calc(var(--lumoralingo-titlebar-height) - 8px);
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--lumoralingo-titlebar-btn-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  .lumoralingo-desktop-shell-btn:hover {
    background: var(--lumoralingo-titlebar-btn-hover);
    border-color: var(--lumoralingo-titlebar-btn-border);
  }

  .lumoralingo-desktop-shell-btn:active {
    transform: translateY(1px);
  }

  .lumoralingo-desktop-shell-btn--close:hover {
    background: rgb(var(--color-accent-danger-rgb, 255 68 68) / 0.16);
    border-color: rgb(var(--color-accent-danger-rgb, 255 68 68) / 0.34);
    color: rgb(var(--color-accent-danger-rgb, 255 68 68) / 0.86);
  }

  .lumoralingo-desktop-shell-btn svg {
    width: 11px;
    height: 11px;
    stroke: currentColor;
    stroke-width: 1.9;
    fill: none;
  }

  :root {
    scrollbar-color:
      rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.3)
      color-mix(in srgb, var(--color-bg-elevated, #121212) 90%, black 10%);
    scrollbar-width: thin;
  }

  ::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }

  ::-webkit-scrollbar-track {
    background: color-mix(in srgb, var(--color-bg-elevated, #121212) 90%, black 10%);
    border-radius: 999px;
  }

  ::-webkit-scrollbar-thumb {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--color-bg-elevated, #121212) 82%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.35) 18%),
      color-mix(in srgb, var(--color-bg-surface, #0a0a0a) 86%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.25) 14%)
    );
    border-radius: 999px;
    border: 1px solid rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.16);
  }

  ::-webkit-scrollbar-thumb:hover {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--color-bg-elevated, #121212) 72%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.42) 28%),
      color-mix(in srgb, var(--color-bg-surface, #0a0a0a) 78%, rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.36) 22%)
    );
    border-color: rgb(var(--color-accent-primary-rgb, 0 255 148) / 0.3);
  }
`;

const DESKTOP_POLISH_SCRIPT = `(() => {
  try {
    if (!/Win/i.test(navigator.platform || '')) {
      return;
    }

    const rootEl = document.getElementById('root');
    const rootStyle = window.getComputedStyle(document.documentElement);
    const rawHeight = rootStyle.getPropertyValue('--lumoralingo-titlebar-height') || '0px';
    const fromVar = Number.parseFloat(rawHeight);
    const fromRootTop = rootEl ? rootEl.getBoundingClientRect().top : 0;
    let height = fromRootTop > 0 ? fromRootTop : fromVar;
    if (!Number.isFinite(height) || height <= 0) {
      height = 38;
    }
    height = Math.max(34, Math.min(48, Math.round(height)));
    document.documentElement.style.setProperty('--lumoralingo-titlebar-height', String(height) + 'px');

    if (rootEl) {
      rootEl.style.position = 'fixed';
      rootEl.style.top = String(height) + 'px';
      rootEl.style.right = '0';
      rootEl.style.bottom = '0';
      rootEl.style.left = '0';
      rootEl.style.minHeight = '0';
      rootEl.style.overflow = 'hidden';
    }

    if (document.getElementById('lumoralingo-desktop-shell-titlebar')) {
      return;
    }

    const shell = window.lumoraDesktop;
    if (!shell?.minimizeWindow || !shell?.toggleMaximizeWindow || !shell?.closeWindow) {
      return;
    }

    const titlebar = document.createElement('div');
    titlebar.id = 'lumoralingo-desktop-shell-titlebar';
    titlebar.setAttribute('aria-hidden', 'true');
    titlebar.style.height = String(height) + 'px';

    const drag = document.createElement('div');
    drag.id = 'lumoralingo-desktop-shell-drag';
    drag.textContent = 'LumoraLingo';

    const controls = document.createElement('div');
    controls.id = 'lumoralingo-desktop-shell-controls';

    const mkBtn = (cls, title, svgPath, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lumoralingo-desktop-shell-btn ' + cls;
      btn.setAttribute('title', title);
      btn.setAttribute('tabindex', '-1');
      btn.innerHTML = "<svg viewBox='0 0 12 12' aria-hidden='true'><path d='" + svgPath + "'/></svg>";
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        void onClick();
      });
      return btn;
    };

    controls.appendChild(
      mkBtn('lumoralingo-desktop-shell-btn--min', 'Minimize', 'M2 6h8', () => shell.minimizeWindow()),
    );
    controls.appendChild(
      mkBtn('lumoralingo-desktop-shell-btn--max', 'Maximize', 'M2.5 2.5h7v7h-7z', () => shell.toggleMaximizeWindow()),
    );
    controls.appendChild(
      mkBtn('lumoralingo-desktop-shell-btn--close', 'Close', 'M2.2 2.2l7.6 7.6M9.8 2.2L2.2 9.8', () => shell.closeWindow()),
    );

    titlebar.appendChild(drag);
    titlebar.appendChild(controls);
    document.body.appendChild(titlebar);
  } catch {
    // no-op
  }
})();`;

function applyDesktopRendererPolish(win: BrowserWindow): void {
  const applyPolish = () => {
    void (async () => {
      try {
        await win.webContents.insertCSS(DESKTOP_SCROLLBAR_CSS);
      } catch (error) {
        logDesktop(
          `Failed to apply desktop renderer polish CSS: ${error instanceof Error ? error.message : String(error)}`,
        );
        return;
      }

      try {
        await win.webContents.executeJavaScript(DESKTOP_POLISH_SCRIPT);
      } catch (error) {
        logDesktop(
          `Failed to apply desktop renderer polish script: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
  };

  win.webContents.on("dom-ready", applyPolish);
}

function getDesktopWindowStyleOptions(): Partial<BrowserWindowConstructorOptions> {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      backgroundColor: "#0a0f0d",
      vibrancy: "under-window",
      visualEffectState: "active",
    };
  }

  if (process.platform === "win32") {
    return {
      frame: false,
      titleBarStyle: "hidden",
      roundedCorners: true,
      thickFrame: true,
      backgroundColor: "#0a0f0d",
      hasShadow: true,
    };
  }

  return {
    backgroundColor: "#0a0f0d",
  };
}

function buildRoundedWindowShape(
  width: number,
  height: number,
  radius: number,
): Rectangle[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const safeRadius = Math.max(
    0,
    Math.min(
      Math.floor(radius),
      Math.floor(safeWidth / 2),
      Math.floor(safeHeight / 2),
    ),
  );

  if (safeRadius <= 0) {
    return [{ x: 0, y: 0, width: safeWidth, height: safeHeight }];
  }

  const rows: Rectangle[] = [];
  const centerRectHeight = Math.max(0, safeHeight - safeRadius * 2);

  if (centerRectHeight > 0) {
    rows.push({
      x: 0,
      y: safeRadius,
      width: safeWidth,
      height: centerRectHeight,
    });
  }

  for (let y = 0; y < safeRadius; y += 1) {
    const dy = safeRadius - y - 0.5;
    const inset = Math.max(
      0,
      Math.ceil(safeRadius - Math.sqrt(safeRadius * safeRadius - dy * dy)),
    );
    const rowWidth = Math.max(1, safeWidth - inset * 2);

    rows.push({ x: inset, y, width: rowWidth, height: 1 });
    rows.push({ x: inset, y: safeHeight - y - 1, width: rowWidth, height: 1 });
  }

  return rows;
}

function shouldPreferSystemRoundedCorners(): boolean {
  if (process.platform !== "win32") {
    return false;
  }

  const release = osRelease();
  const build = Number.parseInt(release.split(".")[2] || "0", 10);
  if (!Number.isFinite(build)) {
    return false;
  }

  return build >= 22000;
}

function shouldUseCustomWindowShape(): boolean {
  if (process.platform !== "win32") {
    return false;
  }

  if (shouldPreferSystemRoundedCorners()) {
    return false;
  }

  return process.env.LUMORALINGO_DESKTOP_ENABLE_LEGACY_SHAPE === "true";
}

function applyNativeRoundedShape(win: BrowserWindow): void {
  if (!shouldUseCustomWindowShape()) {
    return;
  }

  const winWithShape = win as BrowserWindow & {
    setShape?: (rectangles: Rectangle[]) => void;
  };

  if (typeof winWithShape.setShape !== "function") {
    return;
  }

  const bounds = win.getBounds();
  if (win.isMaximized() || win.isFullScreen()) {
    winWithShape.setShape([
      {
        x: 0,
        y: 0,
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
      },
    ]);
    return;
  }

  const shape = buildRoundedWindowShape(
    bounds.width,
    bounds.height,
    WINDOW_CORNER_RADIUS,
  );
  winWithShape.setShape(shape);
}

function createMainWindow() {
  const windowIconPath = resolveDesktopIconPath("app-icon.svg") || undefined;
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
    process.env.LUMORALINGO_DESKTOP_OPEN_DEVTOOLS === "true"
  ) {
    win.webContents.openDevTools({ mode: "detach" });
  }

  applyWindowSecurity(win);
  applyDesktopRendererPolish(win);
  applyPermissionSecurity(win);
  attachWindowCrashHandlers(win);

  mainWindow = win;
  win.on("closed", () => {
    mainWindow = null;
  });

  win.on("close", (event) => {
    if (shouldEnableTray() && !isQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  void loadWindowUrl(win);
}

async function createDiagnosticWindow(issue: StartupIssue) {
  const styleOptions = getDesktopWindowStyleOptions();

  const win = new BrowserWindow({
    width: 920,
    height: 640,
    minWidth: 800,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    ...styleOptions,
    webPreferences: {
      preload: resolvePreloadPath(),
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

  mainWindow = win;
  win.on("closed", () => {
    mainWindow = null;
  });

  await showStartupIssue(win, issue);
}

ipcMain.handle(IPC_CHANNELS.openLogDir, async (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.openLogDir);
  const result = await shell.openPath(getDesktopLogDir());
  return result || "";
});

ipcMain.on(IPC_CHANNELS.retryLoad, (event) => {
  if (!isTrustedIpcSender(event)) {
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
  void loadWindowUrl(mainWindow);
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

ipcMain.handle(IPC_CHANNELS.getRuntimeInfo, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.getRuntimeInfo);
  return getRuntimeInfo();
});

ipcMain.handle(IPC_CHANNELS.upsertTask, (_event, rawTask: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.upsertTask);
  const task = sanitizeTaskInput(rawTask);
  if (!task) {
    return false;
  }

  desktopTasks.set(task.id, toTaskRecord(task));
  recomputeDesktopTaskSummary();
  persistDesktopTasks();
  rebuildTrayMenu();
  return true;
});

ipcMain.handle(IPC_CHANNELS.removeTask, (_event, rawTaskId: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.removeTask);
  if (typeof rawTaskId !== "string") {
    return false;
  }

  const taskId = rawTaskId.trim();
  if (!taskId) {
    return false;
  }

  const removed = desktopTasks.delete(taskId);
  if (removed) {
    recomputeDesktopTaskSummary();
    persistDesktopTasks();
    rebuildTrayMenu();
  }
  return removed;
});

ipcMain.handle(IPC_CHANNELS.listTasks, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.listTasks);
  return Array.from(desktopTasks.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
});

ipcMain.handle(IPC_CHANNELS.clearTasks, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.clearTasks);
  desktopTasks.clear();
  recomputeDesktopTaskSummary();
  persistDesktopTasks();
  rebuildTrayMenu();
  return true;
});

ipcMain.handle(IPC_CHANNELS.getSettingsSnapshot, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.getSettingsSnapshot);
  return readDesktopSettingsSnapshot();
});

ipcMain.handle(
  IPC_CHANNELS.saveSettingsSnapshot,
  async (_event, rawSettings: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.saveSettingsSnapshot);
    if (!isRecord(rawSettings)) {
      return false;
    }

    try {
      const previousSettings = readDesktopSettingsSnapshot();
      const settingsPath = getDesktopSettingsPath();
      await mkdirAsync(app.getPath("userData"), { recursive: true });
      await writeFileAsync(
        settingsPath,
        JSON.stringify(rawSettings, null, 2),
        "utf8",
      );
      await applyManagedBackendSettingsChange(previousSettings, rawSettings);
      return true;
    } catch (error) {
      logDesktop(
        `Failed to write desktop settings snapshot: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  },
);

ipcMain.handle(IPC_CHANNELS.exportDiagnosticsBundle, async (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.exportDiagnosticsBundle);
  const iso = new Date().toISOString().replace(/[:.]/g, "-");
  const defaultFileName = `lumoralingo-diagnostics-${iso}.zip`;

  const saveResult = mainWindow
    ? await dialog.showSaveDialog(mainWindow, {
        title: "Export Diagnostics Bundle",
        defaultPath: join(app.getPath("downloads"), defaultFileName),
        filters: [{ name: "ZIP Files", extensions: ["zip"] }],
      })
    : await dialog.showSaveDialog({
        title: "Export Diagnostics Bundle",
        defaultPath: join(app.getPath("downloads"), defaultFileName),
        filters: [{ name: "ZIP Files", extensions: ["zip"] }],
      });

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
    managedBackendActive: Boolean(managedBackendProcess),
    taskSummary: desktopTaskSummary,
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

ipcMain.handle(
  IPC_CHANNELS.openFileDialog,
  async (_event, rawRequest: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.openFileDialog);
    const request = sanitizeOpenFileDialogRequest(rawRequest);
    const properties: OpenDialogOptions["properties"] = ["openFile"];
    if (request.multiSelections) {
      properties.push("multiSelections");
    }

    const options: OpenDialogOptions = {
      title: request.title,
      defaultPath: request.defaultPath,
      filters: request.filters,
      properties,
    };

    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);

    return result.canceled ? [] : result.filePaths;
  },
);

ipcMain.handle(
  IPC_CHANNELS.openDirectoryDialog,
  async (_event, rawRequest: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.openDirectoryDialog);
    const request = sanitizeOpenDirectoryDialogRequest(rawRequest);
    const options: OpenDialogOptions = {
      title: request.title,
      defaultPath: request.defaultPath,
      properties: ["openDirectory"],
    };

    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  },
);

ipcMain.handle(
  IPC_CHANNELS.pickFileFromDialog,
  async (_event, rawRequest: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.pickFileFromDialog);
    const request = sanitizePickFileDialogRequest(rawRequest);
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, {
          title: request.title,
          defaultPath: request.defaultPath,
          filters: request.filters,
          properties: ["openFile"],
        })
      : await dialog.showOpenDialog({
          title: request.title,
          defaultPath: request.defaultPath,
          filters: request.filters,
          properties: ["openFile"],
        });

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const selectedPath = result.filePaths[0];
    if (!selectedPath) {
      return null;
    }

    try {
      const bytes = readFileSync(selectedPath);
      return {
        fileName: basename(selectedPath),
        mimeType: "application/octet-stream",
        dataBase64: bytes.toString("base64"),
      };
    } catch (error) {
      logDesktop(
        `Failed to read selected file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  },
);

ipcMain.handle(
  IPC_CHANNELS.saveFileToDialog,
  async (_event, rawRequest: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.saveFileToDialog);
    const request = sanitizeSaveFileDialogRequest(rawRequest);
    if (!request) {
      return false;
    }

    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, {
          title: request.title,
          defaultPath: request.defaultPath
            ? join(request.defaultPath, request.defaultFileName || "")
            : request.defaultFileName,
          filters: request.filters,
        })
      : await dialog.showSaveDialog({
          title: request.title,
          defaultPath: request.defaultPath
            ? join(request.defaultPath, request.defaultFileName || "")
            : request.defaultFileName,
          filters: request.filters,
        });

    if (result.canceled || !result.filePath) {
      return false;
    }

    try {
      const bytes = Buffer.from(request.dataBase64, "base64");
      writeFileSync(result.filePath, bytes);
      return true;
    } catch (error) {
      logDesktop(
        `Failed to save file from dialog: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  },
);

ipcMain.handle(
  IPC_CHANNELS.saveFileToPath,
  async (_event, rawRequest: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.saveFileToPath);
    const request = sanitizeSaveFileToPathRequest(rawRequest);
    if (!request) {
      return {
        ok: false,
        errorCode: "invalid_request",
        errorMessage: "Invalid save request payload.",
      } satisfies SaveFileToPathResult;
    }

    let tempPath: string | null = null;

    try {
      if (!isDesktopPathAllowed(request.directoryPath)) {
        return {
          ok: false,
          errorCode: "invalid_request",
          errorMessage: "Directory path is outside allowed desktop roots.",
        } satisfies SaveFileToPathResult;
      }

      mkdirSync(request.directoryPath, { recursive: true });

      const bytes = Buffer.from(request.dataBase64, "base64");
      const targetPath = resolveUniqueFilePath(
        request.directoryPath,
        request.fileName,
      );
      tempPath = `${targetPath}.tmp-${Date.now()}`;

      writeFileSync(tempPath, bytes);
      renameSync(tempPath, targetPath);

      return {
        ok: true,
        savedPath: targetPath,
      } satisfies SaveFileToPathResult;
    } catch (error) {
      if (tempPath && existsSync(tempPath)) {
        try {
          unlinkSync(tempPath);
        } catch {
          // Ignore cleanup errors.
        }
      }

      const message = error instanceof Error ? error.message : String(error);
      logDesktop(`Failed to save file to path: ${message}`);
      return {
        ok: false,
        errorCode: "write_failed",
        errorMessage: message,
      } satisfies SaveFileToPathResult;
    }
  },
);

ipcMain.handle(IPC_CHANNELS.readClipboardText, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.readClipboardText);
  return clipboard.readText();
});

ipcMain.handle(IPC_CHANNELS.writeClipboardText, (_event, rawValue: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.writeClipboardText);
  if (typeof rawValue !== "string") {
    return false;
  }

  const value = rawValue.slice(0, 50000);
  clipboard.writeText(value);
  return true;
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

ipcMain.handle(IPC_CHANNELS.getSystemPath, (_event, rawName: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.getSystemPath);
  if (!isValidNativePathName(rawName)) {
    return null;
  }

  return app.getPath(rawName);
});

ipcMain.handle(
  IPC_CHANNELS.readTextFile,
  async (_event, rawFilePath: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.readTextFile);
    if (typeof rawFilePath !== "string") {
      return null;
    }

    const filePath = rawFilePath.trim();
    if (!filePath || !isDesktopPathAllowed(filePath) || !existsSync(filePath)) {
      return null;
    }

    try {
      return await readFileAsync(filePath, "utf8");
    } catch (error) {
      logDesktop(
        `Failed to read text file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  },
);

ipcMain.handle(
  IPC_CHANNELS.readBinaryFile,
  async (_event, rawFilePath: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.readBinaryFile);
    if (typeof rawFilePath !== "string") {
      return null;
    }

    const filePath = rawFilePath.trim();
    if (!filePath || !isDesktopPathAllowed(filePath) || !existsSync(filePath)) {
      return null;
    }

    try {
      const bytes = await readFileAsync(filePath);
      return {
        fileName: basename(filePath),
        mimeType: "application/octet-stream",
        dataBase64: bytes.toString("base64"),
      };
    } catch (error) {
      logDesktop(
        `Failed to read binary file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  },
);

ipcMain.handle(
  IPC_CHANNELS.writeTextFile,
  async (_event, rawRequest: unknown) => {
    assertTrustedIpcSender(_event, IPC_CHANNELS.writeTextFile);
    const request = sanitizeWriteTextFileRequest(rawRequest);
    if (!request) {
      return false;
    }

    if (!isDesktopPathAllowed(request.filePath)) {
      return false;
    }

    try {
      await mkdirAsync(dirname(request.filePath), { recursive: true });
      await writeFileAsync(request.filePath, request.content, "utf8");
      return true;
    } catch (error) {
      logDesktop(
        `Failed to write text file: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  },
);

ipcMain.handle(IPC_CHANNELS.deletePath, async (_event, rawPath: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.deletePath);
  if (typeof rawPath !== "string") {
    return false;
  }

  const targetPath = rawPath.trim();
  if (
    !targetPath ||
    !isDesktopPathAllowed(targetPath) ||
    !existsSync(targetPath)
  ) {
    return false;
  }

  try {
    const stats = await statAsync(targetPath);
    if (stats.isDirectory()) {
      return false;
    }
    await unlinkAsync(targetPath);
    return true;
  } catch (error) {
    logDesktop(
      `Failed to delete path: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
});

ipcMain.handle(IPC_CHANNELS.pathExists, async (_event, rawPath: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.pathExists);
  if (typeof rawPath !== "string") {
    return false;
  }
  const targetPath = rawPath.trim();
  if (!targetPath) {
    return false;
  }
  if (!isDesktopPathAllowed(targetPath)) {
    return false;
  }
  try {
    await statAsync(targetPath);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle(IPC_CHANNELS.statPath, async (_event, rawPath: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.statPath);
  if (typeof rawPath !== "string") {
    return null;
  }
  const targetPath = rawPath.trim();
  if (
    !targetPath ||
    !isDesktopPathAllowed(targetPath) ||
    !existsSync(targetPath)
  ) {
    return {
      exists: false,
      isDirectory: false,
      size: 0,
      mtimeMs: 0,
    };
  }

  try {
    const stats = await statAsync(targetPath);
    return {
      exists: true,
      isDirectory: stats.isDirectory(),
      size: stats.size,
      mtimeMs: stats.mtimeMs,
    };
  } catch (error) {
    logDesktop(
      `Failed to stat path: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
});

ipcMain.handle(IPC_CHANNELS.listDirectory, async (_event, rawPath: unknown) => {
  assertTrustedIpcSender(_event, IPC_CHANNELS.listDirectory);
  if (typeof rawPath !== "string") {
    return [];
  }
  const directoryPath = rawPath.trim();
  if (
    !directoryPath ||
    !isDesktopPathAllowed(directoryPath) ||
    !existsSync(directoryPath)
  ) {
    return [];
  }

  try {
    const names = await readdirAsync(directoryPath);
    const entries = await Promise.all(
      names.map(async (name) => {
        const fullPath = join(directoryPath, name);
        try {
          const stats = await statAsync(fullPath);
          return {
            name,
            path: fullPath,
            isDirectory: stats.isDirectory(),
            size: stats.size,
            mtimeMs: stats.mtimeMs,
          };
        } catch {
          return null;
        }
      }),
    );

    return entries.filter((entry): entry is NonNullable<typeof entry> =>
      Boolean(entry),
    );
  } catch (error) {
    logDesktop(
      `Failed to list directory: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
});

ipcMain.handle(IPC_CHANNELS.windowMinimize, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.windowMinimize);
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow) {
    return false;
  }
  targetWindow.minimize();
  return true;
});

ipcMain.handle(IPC_CHANNELS.windowToggleMaximize, (event) => {
  assertTrustedIpcSender(event, IPC_CHANNELS.windowToggleMaximize);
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
  assertTrustedIpcSender(event, IPC_CHANNELS.windowClose);
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow) {
    return false;
  }
  targetWindow.close();
  return true;
});

const lockAcquired = app.requestSingleInstanceLock();

if (!lockAcquired) {
  app.quit();
}

app.on("second-instance", (_event, argv) => {
  if (!mainWindow) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();

  const deepLink = findDeepLinkFromArgs(argv);
  if (deepLink) {
    void handleDeepLink(deepLink);
  }
});

app.whenReady().then(async () => {
  registerProtocolClient();
  applyAutoLaunchSetting();
  restoreDesktopTasks();
  recomputeDesktopTaskSummary();
  setupApplicationMenu();
  setupTray();
  setupAutoUpdater();

  const startupIssue = await startManagedBackendIfNeeded();
  if (startupIssue) {
    await createDiagnosticWindow(startupIssue);
  } else {
    createMainWindow();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });

  const startupDeepLink = findDeepLinkFromArgs(process.argv);
  if (startupDeepLink) {
    void handleDeepLink(startupDeepLink);
  }
});

app.on("open-url", (event, url) => {
  event.preventDefault();
  void handleDeepLink(url);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  void stopManagedBackend();
});

app.on("child-process-gone", (_event, details) => {
  logDesktop(
    `Child process gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`,
  );
});

process.on("uncaughtException", (error) => {
  logDesktop(`Uncaught exception: ${error.stack || error.message}`);
  void promptRelaunch("Main Process Exception", error.stack || error.message);
});

process.on("unhandledRejection", (reason) => {
  const message =
    reason instanceof Error ? reason.stack || reason.message : String(reason);
  logDesktop(`Unhandled rejection: ${message}`);
});
