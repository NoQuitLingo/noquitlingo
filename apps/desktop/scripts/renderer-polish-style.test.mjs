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
const scrollbarCss = rendererPolishSource.match(
  /:root \{\s*scrollbar-color:[\s\S]*?::-webkit-scrollbar-thumb:hover \{[\s\S]*?\n  \}/,
)?.[0];
const polishScript = rendererPolishSource.match(
  /const DESKTOP_POLISH_SCRIPT = `([\s\S]*?)`;/,
)?.[1];

function runMacPolish({ hasMergedNav }) {
  assert.ok(polishScript, "desktop polish script should be extractable");
  const rootStyle = {};
  const cssProperties = new Map();
  let createdElements = 0;
  const mergedNav = hasMergedNav
    ? { getClientRects: () => [{ width: 800, height: 61 }] }
    : null;
  const context = {
    MutationObserver: class {
      observe() {}
    },
    navigator: { platform: "MacIntel" },
    document: {
      body: { appendChild() {} },
      createElement() {
        createdElements += 1;
        return {};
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
        return id === "root" ? { style: rootStyle } : null;
      },
      querySelector() {
        return mergedNav;
      },
    },
    window: {
      addEventListener() {},
      getComputedStyle: () => ({ display: "block" }),
      lumoraDesktop: {
        platform: "darwin",
        minimizeWindow: async () => true,
        toggleMaximizeWindow: async () => true,
        closeWindow: async () => true,
      },
    },
  };

  vm.runInNewContext(polishScript, context);
  return { createdElements, cssProperties, rootStyle };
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
  /desktopColorTokens\.surfaceCanvas/,
  "desktop injected renderer CSS should use the generated light surface fallback before web tokens load",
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
  /backgroundColor:\s*desktopColorTokens\.surfaceCanvas/,
  "desktop window background should use the same generated surface token as the renderer fallback",
);

const standaloneMacRoute = runMacPolish({ hasMergedNav: false });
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

const mergedMacRoute = runMacPolish({ hasMergedNav: true });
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

process.stdout.write("Desktop renderer polish style guardrails passed.\n");
