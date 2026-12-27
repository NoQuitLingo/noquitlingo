import { app } from "electron";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { NativePathName } from "../shared/ipc";

const allowedAppDataSubdirectoryNames = ["noquitlingo"];

export function normalizeFsPath(filePath: string): string {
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

  try {
    const appDataPath = app.getPath("appData");
    if (appDataPath) {
      for (const subdirectoryName of allowedAppDataSubdirectoryNames) {
        roots.add(normalizeFsPath(join(appDataPath, subdirectoryName)));
      }
    }
  } catch {
    // Ignore unavailable scoped appData roots.
  }

  return Array.from(roots);
}

export function isDesktopPathAllowed(targetPath: string): boolean {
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

export function isValidNativePathName(value: unknown): value is NativePathName {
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
