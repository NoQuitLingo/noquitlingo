import { app, BrowserWindow, shell } from "electron";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const DEV_URL = "http://127.0.0.1:5173";
const PROD_URL = "http://127.0.0.1:8000";
const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/api/performance";

type BackendMode = "external" | "managed" | "sidecar" | "off";

let mainWindow: BrowserWindow | null = null;
let managedBackendProcess: ChildProcess | null = null;

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
}

function logDesktop(message: string): void {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);

  try {
    const logDir = join(app.getPath("userData"), "logs");
    mkdirSync(logDir, { recursive: true });
    appendFileSync(join(logDir, "desktop-main.log"), `${line}\n`, "utf8");
  } catch {
    // Ignore file logging failures.
  }
}

function getOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function getBackendHealthUrl(): string {
  return (
    process.env.NCE_DESKTOP_BACKEND_HEALTH_URL || DEFAULT_BACKEND_HEALTH_URL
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
  if (process.env.NCE_DESKTOP_MANAGED_BACKEND) {
    return parseBool(process.env.NCE_DESKTOP_MANAGED_BACKEND)
      ? "managed"
      : "external";
  }
  return parseBackendMode(process.env.NCE_DESKTOP_BACKEND_MODE);
}

function getBundledBackendCommand(): string | null {
  const override = process.env.NCE_DESKTOP_BACKEND_SIDECAR_CMD;
  if (override) {
    return override;
  }

  const candidates =
    process.platform === "win32"
      ? [
          join(process.resourcesPath, "backend", "nce-backend.exe"),
          join(process.resourcesPath, "backend", "start-backend.cmd"),
        ]
      : [
          join(process.resourcesPath, "backend", "nce-backend"),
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
  if (process.env.NCE_DESKTOP_BACKEND_CMD) {
    return process.env.NCE_DESKTOP_BACKEND_CMD;
  }
  return "uv run python -m app.main";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function startManagedBackendIfNeeded(): Promise<void> {
  const mode = getBackendMode();
  if (mode === "off" || mode === "external") {
    logDesktop(`Backend mode is '${mode}', skipping managed startup.`);
    return;
  }

  if (managedBackendProcess) {
    return;
  }

  const command = getBackendCommandForMode(mode);
  if (!command) {
    logDesktop(
      `Backend mode '${mode}' selected, but no launch command resolved.`,
    );
    return;
  }

  logDesktop(`Starting managed backend process: ${command}`);

  managedBackendProcess = spawn(command, {
    shell: true,
    windowsHide: true,
    stdio: "inherit",
  });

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
  }
}

function stopManagedBackend(): void {
  if (!managedBackendProcess || managedBackendProcess.killed) {
    return;
  }
  logDesktop("Stopping managed backend process.");
  managedBackendProcess.kill();
}

function resolveAppUrl() {
  if (process.env.NCE_DESKTOP_WEB_URL) {
    return process.env.NCE_DESKTOP_WEB_URL;
  }
  return app.isPackaged ? PROD_URL : DEV_URL;
}

async function loadWindowUrl(win: BrowserWindow, retries = 30) {
  const url = resolveAppUrl();
  try {
    logDesktop(`Loading app URL: ${url}`);
    await win.loadURL(url);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logDesktop(`Failed to load URL ${url}: ${message}`);
    if (retries <= 0) {
      await win.loadFile(join(__dirname, "../renderer/index.html"));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await loadWindowUrl(win, retries - 1);
  }
}

function applyWindowSecurity(win: BrowserWindow): void {
  const appOrigin = getOrigin(resolveAppUrl());

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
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
    if (url.startsWith("http://") || url.startsWith("https://")) {
      void shell.openExternal(url);
    }
  });
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  if (!app.isPackaged && process.env.NCE_DESKTOP_OPEN_DEVTOOLS === "true") {
    win.webContents.openDevTools({ mode: "detach" });
  }

  applyWindowSecurity(win);

  mainWindow = win;
  win.on("closed", () => {
    mainWindow = null;
  });

  void loadWindowUrl(win);
}

const lockAcquired = app.requestSingleInstanceLock();

if (!lockAcquired) {
  app.quit();
}

app.on("second-instance", () => {
  if (!mainWindow) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
});

app.whenReady().then(async () => {
  await startManagedBackendIfNeeded();
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  stopManagedBackend();
});

process.on("uncaughtException", (error) => {
  logDesktop(`Uncaught exception: ${error.stack || error.message}`);
});

process.on("unhandledRejection", (reason) => {
  const message =
    reason instanceof Error ? reason.stack || reason.message : String(reason);
  logDesktop(`Unhandled rejection: ${message}`);
});
