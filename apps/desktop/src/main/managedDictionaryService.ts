import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { translateDesktopMessage } from "./i18n";
import { stopOwnedProcess } from "./ownedProcess";
import type { StartupIssue } from "./managedBackend";

const DEFAULT_DICTIONARY_HEALTH_URL = "http://127.0.0.1:8011/readyz";

export type DictionaryMode = "external" | "managed" | "sidecar" | "off";

interface ManagedDictionaryServiceControllerOptions {
  isPackaged: boolean;
  logDesktop: (message: string) => void;
  getManagedDictionaryEnv: () => NodeJS.ProcessEnv;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logManagedDictionaryChunk(
  logDesktop: (message: string) => void,
  prefix: string,
  chunk: Buffer | string,
): void {
  const text = chunk.toString().replace(/\r\n/g, "\n").trim();
  if (!text) return;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) {
      logDesktop(`${prefix} ${trimmed}`);
    }
  }
}

export function createManagedDictionaryServiceController({
  isPackaged,
  logDesktop,
  getManagedDictionaryEnv,
}: ManagedDictionaryServiceControllerOptions) {
  let managedDictionaryProcess: ChildProcess | null = null;

  const getDictionaryHealthUrl = (): string => {
    return (
      process.env.LUMORALINGO_DESKTOP_DICTIONARY_HEALTH_URL ||
      DEFAULT_DICTIONARY_HEALTH_URL
    );
  };

  const getDictionaryBaseUrl = (): string => {
    const healthUrl = getDictionaryHealthUrl();
    return healthUrl.replace(/\/(healthz|readyz)$/, "");
  };

  const getDefaultDictionaryMode = (): DictionaryMode => {
    return isPackaged ? "sidecar" : "off";
  };

  const parseDictionaryMode = (value: string | undefined): DictionaryMode => {
    const normalized = (value || "").toLowerCase();
    switch (normalized) {
      case "external":
      case "managed":
      case "sidecar":
      case "off":
        return normalized as DictionaryMode;
      default:
        return getDefaultDictionaryMode();
    }
  };

  const getDictionaryMode = (): DictionaryMode => {
    if (process.env.LUMORALINGO_DESKTOP_MANAGED_DICTIONARY) {
      return parseBool(process.env.LUMORALINGO_DESKTOP_MANAGED_DICTIONARY)
        ? "managed"
        : "off";
    }
    return parseDictionaryMode(process.env.LUMORALINGO_DESKTOP_DICTIONARY_MODE);
  };

  const getBundledDictionaryCommand = (): string | null => {
    const override = process.env.LUMORALINGO_DESKTOP_DICTIONARY_SIDECAR_CMD;
    if (override) return override;

    const candidates =
      process.platform === "win32"
        ? [
            join(
              process.resourcesPath,
              "backend",
              "lumoralingo-dictionary-service.exe",
            ),
            join(process.resourcesPath, "backend", "start-dictionary.cmd"),
          ]
        : [
            join(
              process.resourcesPath,
              "backend",
              "lumoralingo-dictionary-service",
            ),
            join(process.resourcesPath, "backend", "start-dictionary.sh"),
          ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  };

  const getManagedDictionaryCommand = (): string => {
    if (process.env.LUMORALINGO_DESKTOP_DICTIONARY_CMD) {
      return process.env.LUMORALINGO_DESKTOP_DICTIONARY_CMD;
    }
    return (
      "uv run uvicorn dictionary_service.main:app " +
      "--app-dir apps/services/dictionary-service --host 127.0.0.1 --port 8011"
    );
  };

  const getDictionaryCommandForMode = (mode: DictionaryMode): string | null => {
    if (mode === "managed") return getManagedDictionaryCommand();
    if (mode === "sidecar") return getBundledDictionaryCommand();
    return null;
  };

  const waitForDictionaryReady = async (retries = 30): Promise<boolean> => {
    const healthUrl = getDictionaryHealthUrl();
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        const response = await fetch(healthUrl, { method: "GET" });
        if (response.ok) {
          logDesktop(`Dictionary health check passed: ${healthUrl}`);
          return true;
        }
        logDesktop(
          `Dictionary health probe failed (attempt ${attempt}/${retries}) status=${response.status}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logDesktop(
          `Dictionary health probe error (attempt ${attempt}/${retries}) ${message}`,
        );
      }
      await wait(1000);
    }
    return false;
  };

  const attachManagedDictionaryLogging = (processRef: ChildProcess): void => {
    processRef.stdout?.on("data", (chunk: Buffer | string) => {
      logManagedDictionaryChunk(logDesktop, "[dictionary:stdout]", chunk);
    });
    processRef.stderr?.on("data", (chunk: Buffer | string) => {
      logManagedDictionaryChunk(logDesktop, "[dictionary:stderr]", chunk);
    });
  };

  const startIfNeeded = async (): Promise<StartupIssue | undefined> => {
    const mode = getDictionaryMode();
    if (mode === "off" || mode === "external") {
      logDesktop(`Dictionary mode is '${mode}', skipping managed startup.`);
      return undefined;
    }
    if (managedDictionaryProcess) {
      return undefined;
    }

    const command = getDictionaryCommandForMode(mode);
    if (!command) {
      return {
        code: "dictionary_launcher_missing",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.serviceMissing"),
        diagnosticDetail:
          "Provide a dictionary sidecar binary/script in resources/backend or set LUMORALINGO_DESKTOP_DICTIONARY_SIDECAR_CMD.",
      };
    }

    logDesktop(`Starting managed dictionary process: ${command}`);
    managedDictionaryProcess = spawn(command, {
      shell: true,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: "pipe",
      env: getManagedDictionaryEnv(),
    });
    attachManagedDictionaryLogging(managedDictionaryProcess);

    const startedProcess = managedDictionaryProcess;
    startedProcess.on("exit", (code, signal) => {
      logDesktop(
        `Managed dictionary exited code=${code ?? "null"} signal=${signal ?? "null"}`,
      );
    });
    startedProcess.once("close", () => {
      if (managedDictionaryProcess === startedProcess)
        managedDictionaryProcess = null;
    });

    const ready = await waitForDictionaryReady();
    if (!ready) {
      await stop();
      return {
        code: "dictionary_start_timeout",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.serviceTimeout"),
        diagnosticDetail: `Probe URL: ${getDictionaryHealthUrl()}`,
      };
    }

    return undefined;
  };

  const stop = async (): Promise<void> => {
    const processRef = managedDictionaryProcess;
    if (!processRef || processRef.killed) {
      managedDictionaryProcess = null;
      return;
    }

    logDesktop("Stopping managed dictionary process.");
    const pid = processRef.pid;
    if (pid && process.platform === "win32") {
      await new Promise<void>((resolveKill) => {
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
          windowsHide: true,
        });
        killer.once("error", () => resolveKill());
        killer.once("exit", () => resolveKill());
      });
      managedDictionaryProcess = null;
      return;
    }

    if (pid && process.platform !== "win32") {
      try {
        process.kill(-pid, "SIGTERM");
        managedDictionaryProcess = null;
        return;
      } catch {
        // Fall back to direct kill.
      }
    }

    processRef.kill("SIGTERM");
    managedDictionaryProcess = null;
  };

  const isActive = (): boolean => Boolean(managedDictionaryProcess);

  const stopForRecovery = async (): Promise<void> => {
    const processRef = managedDictionaryProcess;
    if (!processRef) return;
    await stopOwnedProcess(processRef);
    if (managedDictionaryProcess === processRef)
      managedDictionaryProcess = null;
  };

  return {
    getDictionaryHealthUrl,
    getDictionaryBaseUrl,
    getDictionaryMode,
    startIfNeeded,
    stop,
    stopForRecovery,
    isActive,
  };
}
