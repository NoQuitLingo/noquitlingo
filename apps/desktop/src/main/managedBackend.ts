import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { translateDesktopMessage } from "./i18n";
import { stopOwnedProcess } from "./ownedProcess";

const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/readyz";

export type BackendMode = "external" | "managed" | "sidecar" | "off";

export type StartupIssueCode =
  | "backend_launcher_missing"
  | "backend_start_timeout"
  | "dictionary_launcher_missing"
  | "dictionary_start_timeout"
  | "web_app_unreachable";

export type StartupIssue = {
  code: StartupIssueCode;
  title: string;
  message: string;
  diagnosticDetail: string;
};

interface ManagedBackendControllerOptions {
  isPackaged: boolean;
  logDesktop: (message: string) => void;
  getManagedBackendEnv: () => NodeJS.ProcessEnv;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logManagedBackendChunk(
  logDesktop: (message: string) => void,
  prefix: string,
  chunk: Buffer | string,
): void {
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

export function normalizeContentDownloadDirFromSettings(
  settings: Record<string, unknown> | null,
): string {
  const raw = settings?.desktopContentDownloadDir;
  if (typeof raw !== "string") {
    return "";
  }
  return raw.trim();
}

export function createManagedBackendController({
  isPackaged,
  logDesktop,
  getManagedBackendEnv,
}: ManagedBackendControllerOptions) {
  let managedBackendProcess: ChildProcess | null = null;

  const getBackendHealthUrl = (): string => {
    return (
      process.env.LUMORALINGO_DESKTOP_BACKEND_HEALTH_URL ||
      DEFAULT_BACKEND_HEALTH_URL
    );
  };

  const getBackendBaseUrl = (): string => {
    const healthUrl = getBackendHealthUrl();
    return healthUrl
      .replace(/\/readyz$/, "")
      .replace(/\/api\/performance$/, "")
      .replace(/\/healthz$/, "");
  };

  const getDefaultBackendMode = (): BackendMode => {
    return isPackaged ? "sidecar" : "external";
  };

  const parseBackendMode = (value: string | undefined): BackendMode => {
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
  };

  const getBackendMode = (): BackendMode => {
    if (process.env.LUMORALINGO_DESKTOP_MANAGED_BACKEND) {
      return parseBool(process.env.LUMORALINGO_DESKTOP_MANAGED_BACKEND)
        ? "managed"
        : "external";
    }
    return parseBackendMode(process.env.LUMORALINGO_DESKTOP_BACKEND_MODE);
  };

  const getBundledBackendCommand = (): string | null => {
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
  };

  const getManagedBackendCommand = (): string => {
    if (process.env.LUMORALINGO_DESKTOP_BACKEND_CMD) {
      return process.env.LUMORALINGO_DESKTOP_BACKEND_CMD;
    }
    return "uv run python scripts/dev_backend.py --host 0.0.0.0 --port 8000";
  };

  const waitForBackendReady = async (retries = 30): Promise<boolean> => {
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
  };

  const getBackendCommandForMode = (mode: BackendMode): string | null => {
    if (mode === "managed") {
      return getManagedBackendCommand();
    }
    if (mode === "sidecar") {
      return getBundledBackendCommand();
    }
    return null;
  };

  const attachManagedBackendLogging = (processRef: ChildProcess): void => {
    processRef.stdout?.on("data", (chunk: Buffer | string) => {
      logManagedBackendChunk(logDesktop, "[backend:stdout]", chunk);
    });
    processRef.stderr?.on("data", (chunk: Buffer | string) => {
      logManagedBackendChunk(logDesktop, "[backend:stderr]", chunk);
    });
  };

  const startIfNeeded = async (): Promise<StartupIssue | undefined> => {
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
        code: "backend_launcher_missing",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.serviceMissing"),
        diagnosticDetail:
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

    const startedProcess = managedBackendProcess;
    startedProcess.on("exit", (code, signal) => {
      logDesktop(
        `Managed backend exited code=${code ?? "null"} signal=${signal ?? "null"}`,
      );
    });
    startedProcess.once("close", () => {
      if (managedBackendProcess === startedProcess)
        managedBackendProcess = null;
    });

    managedBackendProcess.on("error", (error) => {
      logDesktop(`Managed backend spawn error: ${error.message}`);
    });

    const ready = await waitForBackendReady();
    if (!ready) {
      logDesktop("Managed backend did not become ready within timeout.");
      await stop();
      return {
        code: "backend_start_timeout",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.serviceTimeout"),
        diagnosticDetail: `Probe URL: ${getBackendHealthUrl()}`,
      };
    }

    return undefined;
  };

  const stop = async (): Promise<void> => {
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
        // Fallback to direct kill below.
      }
    }

    processRef.kill("SIGTERM");
    managedBackendProcess = null;
  };

  const isActive = (): boolean => Boolean(managedBackendProcess);

  const stopForRecovery = async (): Promise<void> => {
    const processRef = managedBackendProcess;
    if (!processRef) return;
    await stopOwnedProcess(processRef);
    if (managedBackendProcess === processRef) managedBackendProcess = null;
  };

  return {
    getBackendHealthUrl,
    getBackendMode,
    getBackendBaseUrl,
    startIfNeeded,
    stop,
    stopForRecovery,
    isActive,
  };
}
