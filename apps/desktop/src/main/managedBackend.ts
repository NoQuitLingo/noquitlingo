import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";

import { translateDesktopMessage } from "./i18n";
import {
  confirmSidecarReadiness,
  isSidecarReady,
  spawnOwnedSidecar,
  stopOwnedProcess,
  waitForOwnedProcessCleanup,
} from "./ownedProcess";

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
  connectedOnly: boolean;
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
  connectedOnly,
  logDesktop,
  getManagedBackendEnv,
}: ManagedBackendControllerOptions) {
  let managedBackendProcess: ChildProcess | null = null;
  let backendWithStdinShutdown: ChildProcess | null = null;
  let stopping: { child: ChildProcess; done: Promise<void> } | null = null;

  const getBackendHealthUrl = (): string => {
    return (
      process.env.NOQUITLINGO_DESKTOP_BACKEND_HEALTH_URL ||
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
    if (connectedOnly) return "off";
    if (process.env.NOQUITLINGO_DESKTOP_MANAGED_BACKEND) {
      return parseBool(process.env.NOQUITLINGO_DESKTOP_MANAGED_BACKEND)
        ? "managed"
        : "external";
    }
    return parseBackendMode(process.env.NOQUITLINGO_DESKTOP_BACKEND_MODE);
  };

  let requiresLaunchCheck = true;
  const getBundledBackendCommand = () => {
    const override = process.env.NOQUITLINGO_DESKTOP_BACKEND_SIDECAR_CMD;
    if (override) return { command: override, verifyLaunch: false };

    const [bundled, fallback] =
      process.platform === "win32"
        ? [
            join(process.resourcesPath, "backend", "noquitlingo-backend.exe"),
            join(process.resourcesPath, "backend", "start-backend.cmd"),
          ]
        : [
            join(process.resourcesPath, "backend", "noquitlingo-backend"),
            join(process.resourcesPath, "backend", "start-backend.sh"),
          ];

    if (existsSync(bundled)) return { command: bundled, verifyLaunch: true };
    // The fallback script cannot start a service without an operator command.
    if (process.env.NOQUITLINGO_DESKTOP_BACKEND_CMD && existsSync(fallback)) {
      return process.platform === "win32"
        ? { command: fallback, verifyLaunch: false }
        : { command: "/bin/sh", args: [fallback], verifyLaunch: false };
    }
    return null;
  };

  const getManagedBackendCommand = (): string => {
    if (process.env.NOQUITLINGO_DESKTOP_BACKEND_CMD) {
      return process.env.NOQUITLINGO_DESKTOP_BACKEND_CMD;
    }
    return "uv run python scripts/dev_backend.py --host 0.0.0.0 --port 8000";
  };

  const waitForBackendReady = async (
    child: ChildProcess,
    retries: number,
  ): Promise<boolean> => {
    const healthUrl = getBackendHealthUrl();
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      if (
        managedBackendProcess !== child ||
        child.exitCode !== null ||
        child.signalCode !== null
      ) {
        return false;
      }
      try {
        const response = await fetch(healthUrl, {
          method: "GET",
          signal: AbortSignal.timeout(2000),
        });
        if (response.ok) {
          if (
            requiresLaunchCheck &&
            (managedBackendProcess !== child ||
              !confirmSidecarReadiness(child, response))
          ) {
            logDesktop(
              "Backend readiness response did not match the launched sidecar.",
            );
            return false;
          }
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

    const launch =
      mode === "sidecar"
        ? getBundledBackendCommand()
        : { command: getManagedBackendCommand(), verifyLaunch: false };
    if (!launch) {
      logDesktop(
        `Backend mode '${mode}' selected, but no launch command resolved.`,
      );
      return {
        code: "backend_launcher_missing",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.serviceMissing"),
        diagnosticDetail:
          "Provide a sidecar backend binary/script in resources/backend or set NOQUITLINGO_DESKTOP_BACKEND_SIDECAR_CMD.",
      };
    }

    const { command, verifyLaunch, args } = launch;
    requiresLaunchCheck = verifyLaunch;
    logDesktop(`Starting managed backend process: ${command}`);

    const shutdownOnStdinClose =
      mode === "sidecar" &&
      process.platform === "win32" &&
      extname(command).toLowerCase() === ".exe";
    const spawnOptions = {
      // Bundled paths are executables, not shell text. Operator commands can
      // still include arguments, and Windows batch launchers need cmd.
      shell: !shutdownOnStdinClose && !verifyLaunch && !args,
      detached: process.platform !== "win32",
      windowsHide: true,
      env: getManagedBackendEnv(),
    };
    const startedProcess =
      mode === "sidecar"
        ? spawnOwnedSidecar(
            command,
            shutdownOnStdinClose ? ["--shutdown-on-stdin-close"] : (args ?? []),
            { ...spawnOptions, verifyLaunch },
          )
        : spawn(command, spawnOptions);
    managedBackendProcess = startedProcess;
    if (shutdownOnStdinClose) backendWithStdinShutdown = startedProcess;
    attachManagedBackendLogging(startedProcess);
    startedProcess.on("exit", (code, signal) => {
      logDesktop(
        `Managed backend exited code=${code ?? "null"} signal=${signal ?? "null"}`,
      );
    });
    startedProcess.once("close", async () => {
      await waitForOwnedProcessCleanup(startedProcess);
      if (managedBackendProcess === startedProcess)
        managedBackendProcess = null;
      if (backendWithStdinShutdown === startedProcess)
        backendWithStdinShutdown = null;
    });

    startedProcess.on("error", (error) => {
      logDesktop(`Managed backend spawn error: ${error.message}`);
    });

    // A cold frozen bundle must extract and import its Python dependencies.
    // On macOS the first real startup exceeded the old 30-attempt budget.
    // Keep managed dev startup unchanged and stop early if the owner exits.
    const ready = await waitForBackendReady(
      startedProcess,
      mode === "sidecar" ? 90 : 30,
    );
    if (!ready) {
      logDesktop("Managed backend readiness check failed.");
      if (managedBackendProcess === startedProcess) await stop();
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
    logDesktop("Stopping managed backend process.");
    await stopForRecovery();
  };

  const isActive = (): boolean => Boolean(managedBackendProcess);

  const stopForRecovery = async (): Promise<void> => {
    const child = managedBackendProcess;
    if (!child) return;
    if (stopping?.child === child) return stopping.done;
    const done = stopOwnedProcess(
      child,
      backendWithStdinShutdown === child
        ? {
            onFallback: () =>
              logDesktop(
                "Managed backend did not stop gracefully; terminating owned process tree.",
              ),
          }
        : undefined,
    )
      .then(() => {
        if (managedBackendProcess === child) managedBackendProcess = null;
      })
      .finally(() => {
        if (stopping?.child === child) stopping = null;
      });
    stopping = { child, done };
    return done;
  };

  return {
    getBackendHealthUrl,
    isReady: () =>
      getBackendMode() !== "sidecar" ||
      !requiresLaunchCheck ||
      isSidecarReady(managedBackendProcess),
    getBackendMode,
    getBackendBaseUrl,
    startIfNeeded,
    stop,
    stopForRecovery,
    isActive,
  };
}
