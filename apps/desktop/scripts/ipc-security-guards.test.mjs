import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const desktopRoot = resolve(import.meta.dirname, "..");

function readSource(relativePath) {
  return readFileSync(resolve(desktopRoot, relativePath), "utf8");
}

const indexSource = readSource("src/main/index.ts");
const pathSecuritySource = readSource("src/main/pathSecurity.ts");
const fileSystemIpcSource = readSource("src/main/fileSystemIpc.ts");
const mainIpcChannelsSource = readSource("src/shared/mainIpcChannels.ts");
const preloadSource = readSource("src/preload/index.ts");

assert.match(
  indexSource,
  /DIAGNOSTICS_SAFE_IPC_CHANNELS/,
  "diagnostics file pages should only be trusted for an explicit safe IPC channel set",
);
assert.match(
  indexSource,
  /isTrustedDiagnosticsIpcSender/,
  "diagnostics file pages should use a scoped trust check instead of the app-origin gate",
);
assert.match(
  indexSource,
  /assertTrustedDiagnosticsIpcSender\(event, IPC_CHANNELS\.openLogDir\)/,
  "openLogDir should allow the trusted diagnostics page without weakening general IPC trust",
);

assert.match(
  pathSecuritySource,
  /"appData"/,
  "filesystem allowlist should include the appData root returned by getSystemPath('appData')",
);
assert.match(
  pathSecuritySource,
  /allowedAppDataSubdirectoryNames/,
  "appData access should be restricted to intended scoped application directories",
);

assert.match(
  fileSystemIpcSource,
  /MAX_READ_FILE_BYTES/,
  "full-content desktop file reads should enforce an explicit max-size guard",
);
assert.match(
  fileSystemIpcSource,
  /isDesktopReadableFileAllowed/,
  "readTextFile/readBinaryFile should share the size and allowlist guard",
);

assert.match(
  mainIpcChannelsSource,
  /setNativeTheme: "desktop:set-native-theme"/,
  "native theme updates should use the shared IPC registry",
);
assert.match(
  indexSource,
  /rawTheme !== "system" &&\s+rawTheme !== "light" &&\s+rawTheme !== "dark"/,
  "native theme IPC should reject unknown renderer values",
);
assert.match(
  indexSource,
  /assertTrustedIpcSender\(event, IPC_CHANNELS\.setNativeTheme\)/,
  "native theme IPC should enforce the app-origin sender boundary",
);
assert.match(
  preloadSource,
  /ipcRenderer\.invoke\(IPC_CHANNELS\.setNativeTheme, theme\)/,
  "the preload should expose native theme updates without raw IPC access",
);

const activityIpcSource = readSource("src/main/activityIpcHandlers.ts");
assert.match(
  activityIpcSource,
  /contextInspectorSetSurfaceRegions[\s\S]*?if \(!isCurrentInspectorSender\(event\)\)[\s\S]*?return;[\s\S]*?inspector\.setSurfaceRegions\(regions\)/,
  "Inspector native surface changes must enforce the dedicated main-frame sender boundary",
);
assert.doesNotMatch(
  preloadSource,
  /setSurfaceRegions/,
  "the main app renderer must not control Inspector native regions",
);

process.stdout.write("Desktop IPC security guardrails passed.\n");
