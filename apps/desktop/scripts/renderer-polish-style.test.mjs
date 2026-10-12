import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import {
  loadDesktopTs,
  loadIpcChannels,
} from "./test-helpers/typescript-runtime.mjs";

const desktopRoot = resolve(import.meta.dirname, "..");

function readSource(relativePath) {
  return readFileSync(resolve(desktopRoot, relativePath), "utf8");
}

const rendererPolishSource = readSource("src/main/rendererPolish.ts");
const polishScript = rendererPolishSource.match(
  /const DESKTOP_POLISH_SCRIPT = `([\s\S]*?)`;/,
)?.[1];

function runDesktopPolish({ platform, hasMergedNav }) {
  assert.ok(polishScript, "desktop polish script should be extractable");
  const rootStyle = {};
  const cssProperties = new Map();
  const elementsById = new Map();
  let createdElements = 0;
  const mergedNav = hasMergedNav
    ? { getClientRects: () => [{ width: 800, height: 61 }] }
    : null;
  const context = {
    MutationObserver: class {
      observe() {}
    },
    navigator: { platform },
    document: {
      body: {
        appendChild(element) {
          if (element.id) elementsById.set(element.id, element);
        },
      },
      createElement() {
        createdElements += 1;
        return {
          appendChild() {},
          addEventListener() {},
          remove() {
            if (this.id) elementsById.delete(this.id);
          },
          setAttribute() {},
        };
      },
      documentElement: {
        classList: { toggle() {} },
        style: {
          setProperty(name, value) {
            cssProperties.set(name, value);
          },
        },
      },
      getElementById(id) {
        if (id === "root") return { style: rootStyle };
        return elementsById.get(id) || null;
      },
      querySelector() {
        return mergedNav;
      },
    },
    window: {
      addEventListener() {},
      getComputedStyle: () => ({ display: "block" }),
      lumoraDesktop: {
        platform,
        minimizeWindow: async () => true,
        toggleMaximizeWindow: async () => true,
        closeWindow: async () => true,
      },
    },
  };

  vm.runInNewContext(polishScript, context);
  return {
    createdElements,
    cssProperties,
    hasFallbackTitlebar: elementsById.has("lumoralingo-desktop-shell-titlebar"),
    rootStyle,
  };
}

for (const [platform, titleBarStyle] of [
  ["linux", "hidden"],
  ["win32", "hidden"],
  ["darwin", "hiddenInset"],
]) {
  const frame = loadDesktopTs(
    "main/windowFrame.ts",
    {
      electron: {},
      "node:os": { release: () => "10.0.22000" },
      "./designTokens": { desktopColorTokens: {} },
    },
    { process: { platform } },
  );
  assert.equal(
    frame.getDesktopWindowStyleOptions().titleBarStyle,
    titleBarStyle,
  );
}

// Native drag/click/OS cursor geometry belongs to context-inspector.e2e.mjs.
// This fast owner executes the dual readiness and reload lifetime contract.
const workArea = { x: 0, y: 0, width: 1200, height: 800 };
class ProbeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.visible = false;
    this.shows = 0;
    this.boundsWrites = 0;
    this.webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      isLoading: () => false,
      send() {},
    });
  }
  getBounds() {
    return workArea;
  }
  setBounds() {
    this.boundsWrites++;
  }
  setAlwaysOnTop() {}
  isDestroyed() {
    return false;
  }
  isVisible() {
    return this.visible;
  }
  showInactive() {
    this.visible = true;
    this.shows++;
  }
  hide() {
    this.visible = false;
  }
  loadFile() {
    return Promise.resolve();
  }
  destroy() {
    this.emit("closed");
  }
}
const inspectorModule = loadDesktopTs(
  "main/contextInspectorWindow.ts",
  {
    electron: {
      BrowserWindow: ProbeWindow,
      screen: Object.assign(new EventEmitter(), {
        getPrimaryDisplay: () => ({ workArea }),
      }),
    },
    "../shared/ipc": { IPC_CHANNELS: loadIpcChannels() },
    "./designTokens": {
      desktopColorTokens: { transparentWindowBackground: "#00000000" },
    },
    "./contextInspectorPointer": {
      createContextInspectorPointer: () => ({
        setVisible() {},
        reset() {},
        dispose() {},
      }),
    },
    "./paths": {
      resolveContextInspectorHtmlPath: () => "/inspector.html",
      resolveContextInspectorPreloadPath: () => "/preload.js",
    },
  },
  { process: { platform: "win32" } },
);
for (const rendererFirst of [false, true]) {
  const controller = inspectorModule.createContextInspectorWindowController({
    getMainWindow: () => null,
    getState: () => ({}),
    subscribeState: () => () => {},
    getUiLocale: () => "en",
    logDesktop() {},
  });
  const window = controller.show();
  assert.equal(window.options.movable, false);
  assert.equal(window.isVisible(), false);
  if (rendererFirst) controller.markRendererReady();
  else window.emit("ready-to-show");
  assert.equal(window.shows, 0, "One readiness signal is insufficient");
  if (rendererFirst) window.emit("ready-to-show");
  else controller.markRendererReady();
  assert.equal(window.shows, 1);
  window.webContents.emit("did-start-loading");
  assert.equal(window.isVisible(), false);
  window.webContents.emit("did-finish-load");
  assert.equal(window.shows, 1, "Reload must wait for the new renderer");
  controller.markRendererReady();
  assert.equal(window.shows, 2);
  controller.reposition();
  assert.equal(
    window.boundsWrites,
    0,
    "Unchanged display must not resize the overlay",
  );
  controller.hide();
  controller.markRendererReady();
  assert.equal(window.shows, 2, "Explicit hide must survive late readiness");
  controller.dispose();
}

const standaloneMacRoute = runDesktopPolish({
  platform: "darwin",
  hasMergedNav: false,
});
assert.equal(
  standaloneMacRoute.rootStyle.top,
  "40px",
  "macOS routes without a merged nav should reserve native traffic-light height",
);
assert.equal(
  standaloneMacRoute.cssProperties.get("--lumoralingo-titlebar-height"),
  "40px",
  "macOS standalone routes should publish the shared titlebar inset",
);
assert.equal(
  standaloneMacRoute.createdElements,
  0,
  "macOS should not create the custom fallback titlebar",
);

const mergedMacRoute = runDesktopPolish({
  platform: "darwin",
  hasMergedNav: true,
});
assert.equal(
  mergedMacRoute.rootStyle.top,
  "0px",
  "a merged macOS React titlebar should own its own vertical space",
);
assert.equal(
  mergedMacRoute.createdElements,
  0,
  "a merged macOS titlebar should continue using native traffic lights only",
);

const standaloneLinuxRoute = runDesktopPolish({
  platform: "linux",
  hasMergedNav: false,
});
assert.equal(
  standaloneLinuxRoute.rootStyle.top,
  "61px",
  "Linux frameless routes without a merged nav should reserve custom titlebar height",
);
assert.ok(
  standaloneLinuxRoute.createdElements > 0 &&
    standaloneLinuxRoute.hasFallbackTitlebar,
  "Linux frameless routes should create fallback drag and window controls",
);

process.stdout.write("Desktop renderer polish style guardrails passed.\n");
