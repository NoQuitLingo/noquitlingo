import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { initializeRecoveryController } from "../src/renderer/recoveryController.ts";

const desktopRoot = resolve(import.meta.dirname, "..");

function readSource(relativePath) {
  return readFileSync(resolve(desktopRoot, relativePath), "utf8");
}

function resolveCatalogValue(catalog, dottedKey) {
  return dottedKey
    .split(".")
    .reduce((value, segment) => value?.[segment], catalog);
}

const recoveryMarkup = readSource("src/renderer/index.html");
const recoverySource = readSource("src/renderer/recovery.ts");
const mainSource = readSource("src/main/index.ts");
const autoUpdaterSource = readSource("src/main/autoUpdater.ts");
const fileSystemIpcSource = readSource("src/main/fileSystemIpc.ts");
const desktopCatalog = JSON.parse(
  readSource("../../packages/i18n/src/locales/en-US/desktop.json"),
);
const runtime = {
  locale: "en-US",
  direction: "ltr",
  t(id) {
    const [namespace, key] = id.split(":", 2);
    assert.equal(namespace, "desktop");
    const value = resolveCatalogValue(desktopCatalog, key);
    assert.equal(typeof value, "string", `missing desktop catalog key ${id}`);
    return value;
  },
};
const showStartupIssueSource = mainSource.match(
  /async function showStartupIssue[\s\S]*?\r?\n}\r?\n\r?\nfunction isSameOriginNavigationAbort/,
)?.[0];
const promptRelaunchSource = mainSource.match(
  /async function promptRelaunch[\s\S]*?\r?\n}\r?\n\r?\nfunction attachWindowCrashHandlers/,
)?.[0];
const rendererLogBoundarySource = mainSource.match(
  /const ALLOWED_RENDERER_LOG_MESSAGES[\s\S]*?\r?\n}\r?\n\r?\nfunction formatRendererLogMessage/,
)?.[0];

assert.ok(
  showStartupIssueSource,
  "startup issue boundary should be extractable",
);
assert.ok(promptRelaunchSource, "relaunch prompt should be extractable");
assert.ok(
  rendererLogBoundarySource,
  "renderer log safety boundary should be extractable",
);

assert.match(recoveryMarkup, /role="status"/);
assert.match(recoveryMarkup, /aria-live="polite"/);
assert.match(recoveryMarkup, /id="actions"/);
assert.match(recoveryMarkup, /src="\.\/recovery\.ts"/);
assert.match(recoveryMarkup, /data-i18n-ready/);
assert.doesNotMatch(recoveryMarkup, />\s*Try Again\s*</);
assert.match(recoverySource, /createI18nRuntime/);
assert.match(recoverySource, /params\.get\("locale"\)/);
assert.doesNotMatch(
  recoverySource,
  /params\.get\(["'](?:detail|appUrl|backendMode|healthUrl|logPath)["']\)/,
  "startup recovery must not render runtime internals from query parameters",
);

assert.match(
  showStartupIssueSource,
  /operation=desktop\.runtime\.start code=\$\{issue\.code}/,
  "startup failures should retain bounded operation metadata in local logs",
);
assert.match(
  showStartupIssueSource,
  /locale: getDesktopLocaleResolution\(\)\.locale/,
);
assert.match(showStartupIssueSource, /title: issue\.title/);
assert.match(showStartupIssueSource, /message: issue\.message/);
assert.match(
  mainSource,
  /DIAGNOSTICS_SAFE_IPC_CHANNELS[\s\S]*?IPC_CHANNELS\.exportDiagnosticsBundle/,
  "the local recovery page should be allowed to export diagnostics",
);
assert.match(
  mainSource,
  /ipcMain\.handle\(IPC_CHANNELS\.exportDiagnosticsBundle[\s\S]*?assertTrustedDiagnosticsIpcSender/,
  "diagnostics export should accept only the app or local recovery page",
);
assert.doesNotMatch(
  showStartupIssueSource.match(/query:\s*\{[\s\S]*?\}/)?.[0] ?? "",
  /detail|diagnosticDetail|appUrl|backendMode|healthUrl|logPath/,
  "startup issue query should contain product copy and locale only",
);

assert.match(promptRelaunchSource, /desktop:startup\.restart\.title/);
assert.match(promptRelaunchSource, /desktop:startup\.restart\.detail/);
assert.doesNotMatch(
  promptRelaunchSource,
  /error\.message|error\.stack|getDesktopLogPath|Reason:|Exit code:/,
  "relaunch product copy must not contain raw crash diagnostics",
);

assert.match(autoUpdaterSource, /desktop:updater\.checkFailedTitle/);
assert.match(autoUpdaterSource, /desktop:updater\.actions\.tryAgain/);
assert.match(autoUpdaterSource, /await checkForUpdatesFromMenu\(\)/);
assert.match(autoUpdaterSource, /desktop:updater\.upToDateTitle/);
assert.match(autoUpdaterSource, /desktop:updater\.actions\.restartNow/);
assert.match(autoUpdaterSource, /autoUpdater\.quitAndInstall\(\)/);
assert.doesNotMatch(
  autoUpdaterSource,
  /message:\s*(?:message|error\.message)/,
  "update dialogs must not render caught exception messages",
);
assert.doesNotMatch(
  autoUpdaterSource,
  /Auto-update feed URL set/,
  "update diagnostics must not record the configured feed URL",
);

assert.doesNotMatch(
  fileSystemIpcSource,
  /errorMessage:\s*message/,
  "desktop file IPC must not return native error messages to product UI",
);
assert.match(fileSystemIpcSource, /errorCode: "cancelled"/);
assert.match(fileSystemIpcSource, /errorCode: "write_failed"/);
assert.doesNotMatch(
  fileSystemIpcSource,
  /Check folder access and try again/,
  "desktop file IPC should return stable codes instead of English product copy",
);

assert.match(rendererLogBoundarySource, /"client\.action_failure"/);
assert.match(rendererLogBoundarySource, /ALLOWED_RENDERER_LOG_DATA_KEYS/);
assert.match(rendererLogBoundarySource, /UNSAFE_RENDERER_LOG_VALUE/);
assert.doesNotMatch(
  rendererLogBoundarySource,
  /data\[key\]\s*=\s*value/,
  "renderer logs must not persist arbitrary renderer values",
);

class FakeElement {
  constructor(id) {
    this.id = id;
    this.attributes = new Map();
    this.dataset = {};
    this.disabled = false;
    this.hidden = true;
    this.listeners = new Map();
    this.textContent = "";
    this.focused = false;
  }

  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  async click() {
    const listener = this.listeners.get("click");
    assert.ok(listener, `${this.id} should have a click handler`);
    return listener();
  }

  focus() {
    this.focused = true;
  }
}

function runRecoveryRenderer({ api = {}, search = "" } = {}) {
  const ids = [
    "eyebrow",
    "title",
    "message",
    "data-safe",
    "guidance",
    "actions",
    "retry",
    "exportDiagnostics",
    "openLogs",
    "restoreLocalData",
    "status",
    "close",
    "privacy",
  ];
  const elements = new Map(ids.map((id) => [id, new FakeElement(id)]));
  let reloadCalls = 0;
  let closeCalls = 0;
  const params = new URLSearchParams(search);
  const documentElement = { dataset: {}, dir: "", lang: "" };
  const documentRef = {
    documentElement,
    title: "",
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };
  const windowRef = {
    location: {
      reload() {
        reloadCalls += 1;
      },
    },
    lumoraDesktop: api,
    close() {
      closeCalls += 1;
    },
  };

  initializeRecoveryController({
    runtime,
    documentRef,
    windowRef,
    title: params.get("title"),
    message: params.get("message"),
    canRestoreLocalData: params.get("localRecoveryAllowed") === "1",
  });
  return {
    documentRef,
    elements,
    get closeCalls() {
      return closeCalls;
    },
    get reloadCalls() {
      return reloadCalls;
    },
  };
}

let retryCalls = 0;
const successful = runRecoveryRenderer({
  search:
    "?title=Safe%20title&message=Safe%20message&detail=PRIVATE_PATH&appUrl=https%3A%2F%2Fprivate.example",
  api: {
    retryLoad() {
      retryCalls += 1;
    },
    async exportDiagnosticsBundle() {
      return "C:\\Users\\private\\diagnostics.zip";
    },
    async openLogDir() {
      return "";
    },
  },
});

assert.equal(successful.elements.get("title").textContent, "Safe title");
assert.equal(successful.elements.get("message").textContent, "Safe message");
assert.equal(successful.elements.get("retry").focused, true);
assert.equal(successful.documentRef.documentElement.lang, "en-US");
assert.equal(successful.documentRef.documentElement.dataset.i18nReady, "true");
assert.equal(
  successful.elements.get("actions").attributes.get("aria-label"),
  "Startup recovery actions",
);

await successful.elements.get("retry").click();
assert.equal(retryCalls, 1);
assert.equal(successful.elements.get("retry").disabled, true);
assert.match(successful.elements.get("status").textContent, /Trying to start/);

await successful.elements.get("exportDiagnostics").click();
assert.match(
  successful.elements.get("status").textContent,
  /Nothing was uploaded/,
);
assert.doesNotMatch(successful.elements.get("status").textContent, /Users|\\/);
assert.equal(successful.elements.get("exportDiagnostics").disabled, false);

await successful.elements.get("openLogs").click();
assert.match(
  successful.elements.get("status").textContent,
  /No files were uploaded/,
);
assert.equal(successful.elements.get("openLogs").disabled, false);

await successful.elements.get("close").click();
assert.equal(successful.closeCalls, 1);

const cancelledExport = runRecoveryRenderer({
  api: {
    async exportDiagnosticsBundle() {
      return null;
    },
  },
});
await cancelledExport.elements.get("exportDiagnostics").click();
assert.match(
  cancelledExport.elements.get("status").textContent,
  /No diagnostics bundle was saved/,
);

const failedActions = runRecoveryRenderer({
  api: {
    async exportDiagnosticsBundle() {
      throw new Error("C:\\private\\native failure");
    },
    async openLogDir() {
      return "C:\\private\\shell failure";
    },
  },
});
await failedActions.elements.get("exportDiagnostics").click();
assert.match(
  failedActions.elements.get("status").textContent,
  /couldn't be exported/,
);
assert.doesNotMatch(
  failedActions.elements.get("status").textContent,
  /private|native/i,
);
await failedActions.elements.get("openLogs").click();
assert.match(
  failedActions.elements.get("status").textContent,
  /couldn't be opened/,
);
assert.doesNotMatch(
  failedActions.elements.get("status").textContent,
  /private|shell/i,
);

const browserFallback = runRecoveryRenderer();
await browserFallback.elements.get("retry").click();
assert.equal(browserFallback.reloadCalls, 1);

let restoreCalls = 0;
const localRestore = runRecoveryRenderer({
  search: "?localRecoveryAllowed=1",
  api: {
    async restoreLocalRecoveryArchive() {
      restoreCalls += 1;
      return { status: "cancelled" };
    },
  },
});
assert.equal(localRestore.elements.get("restoreLocalData").hidden, false);
await localRestore.elements.get("restoreLocalData").click();
assert.equal(restoreCalls, 1);
assert.equal(localRestore.elements.get("status").hidden, true);
assert.equal(localRestore.elements.get("retry").disabled, false);
assert.equal(browserFallback.elements.get("restoreLocalData").hidden, true);

process.stdout.write("Desktop startup recovery test passed.\n");
