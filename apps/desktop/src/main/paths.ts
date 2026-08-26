import { app } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function getDesktopIconsDir(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, "icons");
  }
  return join(app.getAppPath(), "assets", "icons");
}

export function getDesktopIconCandidates(fileName: string): string[] {
  return [
    join(getDesktopIconsDir(), fileName),
    join(app.getAppPath(), "assets", "icons", fileName),
    join(process.cwd(), "apps", "desktop", "assets", "icons", fileName),
  ];
}

export function resolveDesktopIconPath(fileName: string): string | null {
  for (const candidate of getDesktopIconCandidates(fileName)) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolvePreloadPath(): string {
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

export function resolveContextInspectorPreloadPath(): string {
  const candidates = [
    join(__dirname, "../preload/contextInspector.js"),
    join(__dirname, "../preload/contextInspector.mjs"),
    join(__dirname, "../preload/contextInspector.cjs"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

export function resolveContextInspectorHtmlPath(): string {
  return join(__dirname, "../renderer/context-inspector/index.html");
}

export function getDesktopLogPath(): string {
  return join(app.getPath("userData"), "logs", "desktop-main.log");
}

export function getDesktopLogDir(): string {
  return join(app.getPath("userData"), "logs");
}

export function getDesktopLogBackupPath(): string {
  return join(getDesktopLogDir(), "desktop-main.log.1");
}

export function getDesktopSettingsPath(): string {
  return join(app.getPath("userData"), "desktop-settings.json");
}

export function getDesktopProfileStorePath(): string {
  return join(app.getPath("userData"), "lumoralingo.sqlite");
}

export function getDesktopLocalBackendDatabasePath(): string {
  return join(app.getPath("userData"), "local", "lumoralingo.sqlite");
}

export function getDesktopLocalDictionaryArtifactsPath(): string {
  return join(app.getPath("userData"), "local", "dictionary-artifacts");
}

export function getDesktopTasksPath(): string {
  return join(app.getPath("userData"), "desktop-tasks.json");
}
