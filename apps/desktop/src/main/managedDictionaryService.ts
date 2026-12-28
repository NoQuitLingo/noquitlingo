import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { translateDesktopMessage } from "./i18n";
import {
  confirmSidecarReadiness,
  isSidecarReady,
  spawnOwnedSidecar,
  stopOwnedProcess,
  waitForOwnedProcessCleanup,
} from "./ownedProcess";
import type { StartupIssue } from "./managedBackend";

const DEFAULT_DICTIONARY_HEALTH_URL = "http://127.0.0.1:8011/readyz";

export type DictionaryMode = "external" | "managed" | "sidecar" | "off";

interface ManagedDictionaryServiceControllerOptions {
  isPackaged: boolean;
  connectedOnly: boolean;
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
  connectedOnly,
  logDesktop,
  getManagedDictionaryEnv,
}: ManagedDictionaryServiceControllerOptions) {
  let managedDictionaryProcess: ChildProcess | null = null;

  const getDictionaryHealthUrl = (): string => {
    return (
      process.env.NOQUITLINGO_DESKTOP_DICTIONARY_HEALTH_URL ||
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
    if (connectedOnly) return "off";
    if (process.env.NOQUITLINGO_DESKTOP_MANAGED_DICTIONARY) {
      return parseBool(process.env.NOQUITLINGO_DESKTOP_MANAGED_DICTIONARY)
        ? "managed"
        : "off";
    }
    return parseDictionaryMode(process.env.NOQUITLINGO_DESKTOP_DICTIONARY_MODE);
  };

  let requiresLaunchCheck = true;
  const getBundledDictionaryCommand = () => {
    const override = process.env.NOQUITLINGO_DESKTOP_DICTIONARY_SIDECAR_CMD;
    if (override) return { command: override, verifyLaunch: false };

    const candidates =
      process.platform === "win32"
        ? [
            join(
              process.resourcesPath,
              "backend",
              "noquitlingo-dictionary-service.exe",
            ),
            join(process.resourcesPath, "backend", "start-dictionary.cmd"),
          ]
        : [
            join(
              process.resourcesPath,
              "backend",
              "noquitlingo-dictionary-service",
            ),
            join(process.resourcesPath, "backend", "start-dictionary.sh"),
          ];

    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate.endsWith(".sh")
          ? { command: "/bin/sh", args: [candidate], verifyLaunch: true }
          : { command: candidate, verifyLaunch: true };
      }
    }
    return null;
  };

  const getManagedDictionaryCommand = (): string => {
    if (process.env.NOQUITLINGO_DESKTOP_DICTIONARY_CMD) {
      return process.env.NOQUITLINGO_DESKTOP_DICTIONARY_CMD;
    }
    return (
      "uv run uvicorn dictionary_service.main:app " +
      "--app-dir apps/services/dictionary-service --host 127.0.0.1 --port 8011"
    );
  };

  const waitForDictionaryReady = async (
    child: ChildProcess,
    verifyLaunch: boolean,
    retries = 30,
  ): Promise<boolean> => {
    const healthUrl = getDictionaryHealthUrl();
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      if (
        verifyLaunch &&
        (managedDictionaryProcess !== child ||
          child.exitCode !== null ||
          child.signalCode !== null)
      )
        return false;
      try {
        const response = await fetch(healthUrl, {
          method: "GET",
          signal: verifyLaunch ? AbortSignal.timeout(2000) : undefined,
        });
        if (response.ok) {
          if (
            verifyLaunch &&
            (managedDictionaryProcess !== child ||
              !confirmSidecarReadiness(child, response))
          ) {
            logDesktop(
              "Dictionary readiness response did not match the launched sidecar.",
            );
            return false;
          }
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

    const launch =
      mode === "sidecar"
        ? getBundledDictionaryCommand()
        : { command: getManagedDictionaryCommand(), verifyLaunch: false };
    if (!launch) {
      return {
        code: "dictionary_launcher_missing",
        title: translateDesktopMessage("desktop:startup.title"),
        message: translateDesktopMessage("desktop:startup.serviceMissing"),
        diagnosticDetail:
          "Provide a dictionary sidecar binary/script in resources/backend or set NOQUITLINGO_DESKTOP_DICTIONARY_SIDECAR_CMD.",
      };
    }

    const { command, verifyLaunch } = launch;
    requiresLaunchCheck = verifyLaunch;
    logDesktop(`Starting managed dictionary process: ${command}`);
    const spawnOptions = {
      shell: !verifyLaunch || command.endsWith(".cmd"),
      detached: process.platform !== "win32",
      windowsHide: true,
      env: getManagedDictionaryEnv(),
    };
    managedDictionaryProcess =
      mode === "sidecar"
        ? spawnOwnedSidecar(command, launch.args ?? [], {
            ...spawnOptions,
            verifyLaunch,
          })
        : spawn(command, spawnOptions);
    attachManagedDictionaryLogging(managedDictionaryProcess);

    const startedProcess = managedDictionaryProcess;
    startedProcess.on("error", (error) => {
      logDesktop(`Managed dictionary spawn error: ${error.message}`);
    });
    startedProcess.on("exit", (code, signal) => {
      logDesktop(
        `Managed dictionary exited code=${code ?? "null"} signal=${signal ?? "null"}`,
      );
    });
    startedProcess.once("close", async () => {
      await waitForOwnedProcessCleanup(startedProcess);
      if (managedDictionaryProcess === startedProcess)
        managedDictionaryProcess = null;
    });

    const ready = await waitForDictionaryReady(startedProcess, verifyLaunch);
    if (!ready) {
      if (managedDictionaryProcess === startedProcess) await stop();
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
    logDesktop("Stopping managed dictionary process.");
    await stopForRecovery();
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
    isReady: () =>
      getDictionaryMode() !== "sidecar" ||
      !requiresLaunchCheck ||
      isSidecarReady(managedDictionaryProcess),
    getDictionaryBaseUrl,
    getDictionaryMode,
    startIfNeeded,
    stop,
    stopForRecovery,
    isActive,
  };
}
