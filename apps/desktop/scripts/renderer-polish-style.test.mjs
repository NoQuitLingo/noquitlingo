import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

const desktopRoot = resolve(import.meta.dirname, "..");

function readSource(relativePath) {
  return readFileSync(resolve(desktopRoot, relativePath), "utf8");
}

const rendererPolishSource = readSource("src/main/rendererPolish.ts");
const windowFrameSource = readSource("src/main/windowFrame.ts");
const contextInspectorWindowSource = readSource(
  "src/main/contextInspectorWindow.ts",
);
const contextInspectorPointerSource = readSource(
  "src/main/contextInspectorPointer.ts",
);
assert.doesNotMatch(
  contextInspectorPointerSource,
  /\.setShape\(/,
  "Inspector cursor input policy must not clip sprite rendering",
);
const activityIpcHandlersSource = readSource("src/main/activityIpcHandlers.ts");
const contextInspectorMarkup = readSource(
  "src/renderer/context-inspector/index.html",
);
const contextInspectorStyles = readSource(
  "src/renderer/context-inspector/styles.css",
);
const contextInspectorRendererSource = readSource(
  "src/renderer/context-inspector/index.ts",
);
const scrollbarCss = rendererPolishSource.match(
  /:root \{\s*scrollbar-color:[\s\S]*?::-webkit-scrollbar-thumb:hover \{[\s\S]*?\n  \}/,
)?.[0];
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

assert.doesNotMatch(
  rendererPolishSource,
  /#0a0f0d|#121212|#0a0a0a/,
  "desktop injected renderer CSS should not use near-black fallbacks that flash on auth routes",
);
assert.doesNotMatch(
  rendererPolishSource,
  /\bblack\b/i,
  "desktop injected renderer CSS should not mix scrollbar tracks toward black",
);
assert.doesNotMatch(
  scrollbarCss ?? "",
  /color-(action|accent|border)-/,
  "desktop injected scrollbar CSS should stay neutral instead of inheriting brand or accent hues",
);
assert.match(
  scrollbarCss ?? "",
  /rgb\(var\(--color-text-primary-rgb, \$\{desktopColorTokens\.textPrimaryRgb\}\) \/ 0\.16\)/,
  "desktop injected scrollbar CSS should use a subtle generated neutral thumb",
);
assert.match(
  rendererPolishSource,
  /desktopColorTokens\.surfaceDesktopCanvas/,
  "desktop injected renderer CSS should use the generated desktop surface fallback before web tokens load",
);
assert.match(
  rendererPolishSource,
  /lumoralingo-icon-bubble\.svg/,
  "desktop fallback titlebar should use the same product icon as the auth titlebar during refresh",
);
assert.doesNotMatch(
  rendererPolishSource,
  /drag\.textContent\s*=\s*['"]LumoraLingo['"]/,
  "desktop fallback titlebar should not flash a text-only header before React mounts",
);
assert.match(
  rendererPolishSource,
  /M5 12h14/,
  "desktop fallback minimize icon should match the lucide Minus icon used by React titlebars",
);
assert.match(
  rendererPolishSource,
  /M15 3h6v6/,
  "desktop fallback maximize icon should match the lucide Maximize2 icon used by React titlebars",
);
assert.match(
  rendererPolishSource,
  /M18 6 6 18/,
  "desktop fallback close icon should match the lucide X icon used by React titlebars",
);
assert.match(
  rendererPolishSource,
  /width:\s*16px;[\s\S]*height:\s*16px;[\s\S]*stroke-width:\s*2;/,
  "desktop fallback window control icons should keep the same weight and size as React lucide icons",
);
assert.match(
  rendererPolishSource,
  /lumoralingo-desktop-shell-btn--max svg \{[\s\S]*width:\s*14px;[\s\S]*height:\s*14px;/,
  "desktop fallback maximize icon should match the smaller React Maximize2 size",
);
assert.doesNotMatch(
  windowFrameSource,
  /backgroundColor:\s*"#[0-9a-f]{3,8}"/i,
  "desktop window background should use generated tokens instead of hardcoded colors",
);
assert.match(
  windowFrameSource,
  /backgroundColor:\s*desktopColorTokens\.surfaceDesktopCanvas/,
  "desktop window background should use the same generated desktop surface token as the renderer fallback",
);
assert.match(
  windowFrameSource,
  /process\.platform === ["']linux["'][\s\S]*?titleBarStyle:\s*["']hidden["']/,
  "Linux must hide the native title bar when the renderer provides window controls",
);
assert.match(
  contextInspectorWindowSource,
  /movable:\s*false/,
  "the click-through Inspector overlay must never move natively",
);
assert.doesNotMatch(
  contextInspectorWindowSource,
  /movable:\s*true/,
  "Inspector dragging must not reintroduce native window movement",
);
assert.doesNotMatch(
  contextInspectorMarkup,
  /drag-handle/,
  "Context Inspector must not add a separate drag grip",
);
assert.match(
  contextInspectorMarkup,
  /id="lumen"[\s\S]*?data-window-drag/,
  "the Lumen control itself must be a direct drag surface",
);
assert.match(
  contextInspectorStyles,
  /\[data-window-drag\]\s*\{[\s\S]*?cursor:\s*grab/,
  "direct Inspector drag surfaces must communicate their behavior",
);
assert.doesNotMatch(
  contextInspectorStyles,
  /-webkit-app-region:\s*drag/,
  "direct Inspector dragging must not use native regions that swallow Lumen clicks",
);
assert.match(
  contextInspectorWindowSource,
  /initialBounds = getTargetDisplay\(getMainWindow\(\)\)\.workArea[\s\S]*?new BrowserWindow\(\{[\s\S]*?\.\.\.initialBounds/,
  "Inspector must be created directly as one stable work-area overlay",
);
assert.match(
  contextInspectorWindowSource,
  /if \(!boundsEqual\(win\.getBounds\(\), nextBounds\)\) \{[\s\S]*?win\.setBounds\(nextBounds\)/,
  "the native overlay may change bounds only when its target display changes",
);
assert.doesNotMatch(
  contextInspectorWindowSource,
  /startWindowDrag|endWindowDrag|setLayoutMode/,
  "ordinary layout and dragging must not mutate native window bounds",
);
assert.doesNotMatch(
  contextInspectorRendererSource,
  /dragWindow|setWindowLayoutMode|is-window-drag-overlay|is-window-drag-preparing/,
  "renderer interaction must remain entirely inside the stable overlay",
);
assert.match(
  contextInspectorStyles,
  /\.stage\s*\{[\s\S]*?right:\s*16px;[\s\S]*?bottom:\s*16px;[\s\S]*?width:\s*92px;[\s\S]*?height:\s*92px;/,
  "collapsed Inspector stage must be anchored inside the stable overlay",
);
assert.match(
  contextInspectorStyles,
  /data-layout="expanded"[\s\S]*?height:\s*min\(1240px, calc\(100vh - 32px\)\)/,
  "expanded layout must resize only the renderer stage",
);
assert.match(
  contextInspectorRendererSource,
  /Math\.hypot\(deltaX, deltaY\) < WINDOW_DRAG_THRESHOLD_PX[\s\S]*?stage\.style\.right[\s\S]*?stage\.style\.bottom/,
  "direct dragging must cross the click threshold and move only the local stage",
);
assert.match(
  contextInspectorRendererSource,
  /pollWindowDrag[\s\S]*?api\.getCursorScreenPoint\(\)[\s\S]*?updateWindowDrag\(drag, cursor\)/,
  "dragging must use the authoritative OS cursor instead of renderer pointer coordinates",
);
assert.doesNotMatch(
  contextInspectorRendererSource,
  /pointerrawupdate|event\.(?:screen|client)[XY]/,
  "synthetic renderer coordinates must not drive Inspector position",
);
assert.match(
  activityIpcHandlersSource,
  /contextInspectorGetCursorPoint[\s\S]*?assertCurrentInspectorSender[\s\S]*?screen\.getCursorScreenPoint\(\)/,
  "OS cursor reads must remain restricted to the current Inspector main frame",
);
assert.match(
  contextInspectorStyles,
  /\.stage\.is-window-dragging \.lumen\s*\{[\s\S]*?pointer-events:\s*none/,
  "the moving visual must not become a new pointer hit target during drag",
);
assert.match(
  contextInspectorWindowSource,
  /rendererReady[\s\S]*?nativeReadyToShow[\s\S]*?showIfReady/,
  "the Inspector must gate its first native show on both renderer and native readiness",
);
assert.doesNotMatch(
  contextInspectorWindowSource,
  /ready-to-show[\s\S]*?win\.showInactive\(\)/,
  "ready-to-show must not expose the renderer before its initial layout settles",
);
assert.match(
  contextInspectorRendererSource,
  /getState\(\)[\s\S]*?render\(state\)[\s\S]*?syncWindowLayoutMode\(\)[\s\S]*?markRendererReady\(\)/,
  "the renderer must settle its first state and local layout before signaling ready",
);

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
