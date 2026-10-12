import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import {
  executeDesktopTs,
  loadDesktopTs,
  loadIpcChannels,
} from "./test-helpers/typescript-runtime.mjs";

const IPC_CHANNELS = loadIpcChannels();
const source = readFileSync(
  resolve(import.meta.dirname, "../src/main/index.ts"),
  "utf8",
);
const ast = ts.createSourceFile(
  "index.ts",
  source,
  ts.ScriptTarget.Latest,
  true,
);
// Run the actual guards and registrations, not Electron application boot. AST
// selection only isolates their dependencies; none of their logic is copied.
const functions = new Set([
  "getOrigin",
  "isTrustedIpcSender",
  "isTrustedDiagnosticsIpcSender",
  "assertTrustedIpcSender",
  "assertTrustedDiagnosticsIpcSender",
]);
const selected = ast.statements.filter(
  (node) =>
    (ts.isFunctionDeclaration(node) && functions.has(node.name?.text)) ||
    (ts.isVariableStatement(node) &&
      node.declarationList.declarations.some(
        (declaration) =>
          declaration.name.getText(ast) === "DIAGNOSTICS_SAFE_IPC_CHANNELS",
      )) ||
    (ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) &&
      node.expression.expression.getText(ast) === "ipcMain.handle" &&
      ["IPC_CHANNELS.openLogDir", "IPC_CHANNELS.setNativeTheme"].includes(
        node.expression.arguments[0]?.getText(ast),
      )),
);
assert.equal(
  selected.length,
  8,
  "All guard functions and both real registrations must be exercised",
);
const handlers = new Map();
let opened = 0;
const nativeTheme = { themeSource: "system" };
const guards = executeDesktopTs(
  selected.map((node) => node.getText(ast)).join("\n") +
    "\nexports.isTrustedDiagnosticsIpcSender = isTrustedDiagnosticsIpcSender;",
  {},
  {
    IPC_CHANNELS,
    URL,
    fileURLToPath,
    join,
    __dirname: resolve("desktop/main"),
    normalizeFsPath: resolve,
    resolveAppUrl: () => "https://app.example.test/home",
    logDesktop: () => {},
    getDesktopLogDir: () => "/desktop/logs",
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    nativeTheme,
    shell: {
      openPath: async (path) => {
        assert.equal(path, "/desktop/logs");
        opened++;
        return "";
      },
    },
  },
);
function event(url, subframe = false) {
  const mainFrame = { url };
  return {
    sender: { mainFrame, getURL: () => url },
    senderFrame: subframe ? { url } : mainFrame,
  };
}
const theme = handlers.get(IPC_CHANNELS.setNativeTheme);
const logs = handlers.get(IPC_CHANNELS.openLogDir);
const trusted = event("https://app.example.test/settings");
for (const value of ["light", "dark", "system"]) {
  assert.equal(theme(trusted, value), true);
  assert.equal(nativeTheme.themeSource, value);
}
for (const value of ["auto", "", null, {}, 42]) {
  assert.equal(theme(trusted, value), false);
  assert.equal(nativeTheme.themeSource, "system");
}
for (const denied of [
  event("https://foreign.example.test"),
  event("https://app.example.test/frame", true),
  event("not a URL"),
  event("file:///desktop/renderer/index.html"),
]) {
  assert.throws(() => theme(denied, "dark"), /Unauthorized/);
  assert.equal(nativeTheme.themeSource, "system");
}
const fallback = { sender: trusted.sender };
assert.equal(theme(fallback, "light"), true);
const diagnosticsUrl = pathToFileURL(
  resolve("desktop/renderer/index.html"),
).href;
const safeChannels = new Set([
  IPC_CHANNELS.exportDiagnosticsBundle,
  IPC_CHANNELS.openLogDir,
  IPC_CHANNELS.retryLoad,
  IPC_CHANNELS.restoreLocalRecoveryArchive,
]);
for (const channel of new Set(Object.values(IPC_CHANNELS))) {
  assert.equal(
    guards.isTrustedDiagnosticsIpcSender(event(diagnosticsUrl), channel),
    safeChannels.has(channel),
    channel,
  );
  assert.equal(
    guards.isTrustedDiagnosticsIpcSender(event(diagnosticsUrl, true), channel),
    false,
    channel,
  );
}
assert.equal(await logs(event(diagnosticsUrl)), "");
assert.equal(await logs(trusted), "");
for (const denied of [
  event("file:///desktop/renderer/other.html"),
  event(diagnosticsUrl, true),
  event("https://foreign.example.test"),
])
  await assert.rejects(logs(denied), /Unauthorized/);
assert.equal(
  opened,
  2,
  "Untrusted dispatch must never invoke shell operations",
);

const roots = {
  downloads: "D:/Downloads",
  documents: "D:/Documents",
  desktop: "D:/Desktop",
  temp: "D:/Temp",
  userData: "D:/App/User",
  appData: "D:/App",
};
const paths = loadDesktopTs(
  "main/pathSecurity.ts",
  {
    electron: { app: { getPath: (name) => roots[name] } },
    "node:path": win32,
  },
  { process: { platform: "win32" } },
);
for (const path of [
  "D:/Downloads",
  "d:/downloads/audio.mp3",
  "D:/Documents/book.pdf",
  "D:/Desktop/book.epub",
  "D:/Temp/audio.mp3",
  "D:/App/User/cache",
  "D:/App/lumoralingo/state",
])
  assert.equal(paths.isDesktopPathAllowed(path), true, path);
for (const path of [
  "relative/audio.mp3",
  "",
  "D:/Downloads/../Private/key",
  "D:/Downloads-other/key",
  "D:/App",
  "D:/App/other-app/key",
  "D:/Home/key",
])
  assert.equal(paths.isDesktopPathAllowed(path), false, path);

const activityHandlers = new Map();
const activityEvents = new Map();
let surfaceWrites = 0;
let cursorReads = 0;
let currentWindow;
const inspectorUrl = pathToFileURL("/desktop/renderer/inspector.html").href;
const activity = loadDesktopTs("main/activityIpcHandlers.ts", {
  electron: {
    ipcMain: {
      handle: (key, callback) => activityHandlers.set(key, callback),
      on: (key, callback) => activityEvents.set(key, callback),
    },
    screen: {
      getCursorScreenPoint: () => {
        cursorReads++;
        return { x: 12, y: 34 };
      },
    },
  },
  "node:url": { pathToFileURL },
  "../shared/ipc": { IPC_CHANNELS },
  "./paths": {
    resolveContextInspectorHtmlPath: () => "/desktop/renderer/inspector.html",
  },
});
activity.registerActivityIpcHandlers({
  getMainWindow: () => null,
  getActivityCaptureEnabled: () => false,
  isTrustedMainWindowSender: () => false,
  hub: {},
  closeInspector: async () => {},
  logDesktop: () => {},
  inspector: {
    getWindow: () => currentWindow,
    setSurfaceRegions: () => surfaceWrites++,
  },
});
const inspectorEvent = event(inspectorUrl);
currentWindow = {
  webContents: inspectorEvent.sender,
  isDestroyed: () => false,
};
const setRegions = activityEvents.get(
  IPC_CHANNELS.contextInspectorSetSurfaceRegions,
);
const getCursor = activityHandlers.get(
  IPC_CHANNELS.contextInspectorGetCursorPoint,
);
setRegions(inspectorEvent, []);
assert.equal(getCursor(inspectorEvent).x, 12);
for (const denied of [
  event(inspectorUrl),
  { ...inspectorEvent, senderFrame: { url: inspectorUrl } },
  { ...inspectorEvent, senderFrame: { url: "https://app.example.test" } },
]) {
  setRegions(denied, []);
  assert.throws(() => getCursor(denied), /Unauthorized/);
}
currentWindow = {
  webContents: event(inspectorUrl).sender,
  isDestroyed: () => false,
};
setRegions(inspectorEvent, []);
assert.throws(
  () => getCursor(inspectorEvent),
  /Unauthorized/,
  "A retired Inspector must not regain authority",
);
assert.equal(surfaceWrites, 1);
assert.equal(cursorReads, 1);

let bridge;
const invoked = [];
loadDesktopTs(
  "preload/index.ts",
  {
    "../shared/mainIpcChannels": { MAIN_IPC_CHANNELS: IPC_CHANNELS },
    electron: {
      contextBridge: {
        exposeInMainWorld: (_key, api) => {
          bridge = api;
        },
      },
      ipcRenderer: {
        invoke: async (...args) => {
          invoked.push(args);
          return true;
        },
      },
    },
  },
  { process: { platform: "win32" } },
);
await bridge.setNativeTheme("dark");
assert.deepEqual(invoked, [["desktop:set-native-theme", "dark"]]);
assert.equal("setSurfaceRegions" in bridge, false);
assert.equal("invoke" in bridge, false);
process.stdout.write("Desktop IPC security contracts passed.\n");
