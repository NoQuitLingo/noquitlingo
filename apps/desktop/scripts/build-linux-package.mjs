#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findNewestDebPath } from "./verify-linux-package.mjs";

const MAINTAINER_ENV = "NOQUITLINGO_DESKTOP_LINUX_MAINTAINER";
const ELECTRON_CACHE_ENV = "NOQUITLINGO_ELECTRON_DOWNLOAD_CACHE";

export function normalizeMaintainer(value) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    throw new Error(
      `${MAINTAINER_ENV} is required, for example ` +
        `'NoQuitLingo Team <maintainer@example.com>'.`,
    );
  }
  if (/\r|\n|\0/.test(normalized)) {
    throw new Error(`${MAINTAINER_ENV} must be a single line.`);
  }
  const match = normalized.match(/^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/);
  if (!match || !match[1].trim()) {
    throw new Error(
      `${MAINTAINER_ENV} must use the format 'Name <email@example.com>'.`,
    );
  }
  return `${match[1].trim()} <${match[2]}>`;
}

export function normalizeElectronDownloadCache(value) {
  const normalized = String(value || "").trim();
  if (!normalized) {
    return null;
  }
  if (!isAbsolute(normalized) || /\r|\n|\0/.test(normalized)) {
    throw new Error(
      `${ELECTRON_CACHE_ENV} must be a single-line absolute path.`,
    );
  }
  return normalized;
}

export function buildElectronBuilderArgs(maintainer, electronDownloadCache) {
  const args = [
    "--linux",
    "deb",
    "--publish",
    "never",
    "--config.detectUpdateChannel=false",
    `--config.linux.maintainer=${maintainer}`,
  ];
  if (electronDownloadCache) {
    args.push(`--config.electronDownload.cache=${electronDownloadCache}`);
  }
  return args;
}

function main() {
  if (process.platform !== "linux") {
    throw new Error(
      "Linux .deb packages must be built on Linux so bundled native sidecars match the target platform.",
    );
  }
  const maintainer = normalizeMaintainer(process.env[MAINTAINER_ENV]);
  const electronDownloadCache = normalizeElectronDownloadCache(
    process.env[ELECTRON_CACHE_ENV],
  );
  const args = buildElectronBuilderArgs(maintainer, electronDownloadCache);
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const desktopRoot = join(scriptDir, "..");

  if (process.argv.includes("--print")) {
    console.log(`electron-builder ${args.join(" ")}`);
    return;
  }

  const buildStartedAt = Date.now();
  const result = spawnSync("electron-builder", args, {
    cwd: desktopRoot,
    stdio: "inherit",
    shell: false,
    env: process.env,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`electron-builder failed with exit code ${result.status}`);
  }

  const debPath = findNewestDebPath(join(desktopRoot, "release"), {
    notOlderThanMs: buildStartedAt - 2_000,
  });
  const verification = spawnSync(
    process.execPath,
    [join(scriptDir, "verify-linux-package.mjs"), debPath, "--runtime"],
    {
      cwd: desktopRoot,
      stdio: "inherit",
      shell: false,
      env: process.env,
    },
  );
  if (verification.error) {
    throw verification.error;
  }
  if (verification.status !== 0) {
    throw new Error(
      `Linux package verification failed with exit code ${verification.status}`,
    );
  }
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || "")) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
