import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { _electron as electron } from "playwright";
import { createActivityContractHarness } from "./context-contract-harness.mjs";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";
const PORT = 4178;
const BASE_URL = `http://${HOST}:${PORT}`;
let baseTime;
const EXPECTED_COMPACT_SIZE = 92;
const EXPECTED_NARRATION_HEIGHT = 220;
const EXPECTED_EXPANDED_HEIGHT = 1_240;
const EXPECTED_PANEL_MAX_HEIGHT = 1_056;
const INSPECTOR_MARGIN_DIP = 16;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");

function startFixtureServer() {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(`<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Context Inspector E2E</title></head>
  <body><main id="app">context-inspector-e2e-ready</main></body>
</html>`);
  });
  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, () => resolveServer(server));
  });
}

function iso(offsetMs) {
  return new Date(baseTime + offsetMs).toISOString();
}

function routeSource() {
  return {
    ownerId: "web:route",
    role: "ambient",
    attention: "visible",
    updatedAt: iso(0),
    contribution: {
      id: "web:route",
      platform: "desktop",
      domain: "route",
      activity: "navigating",
      priority: 10,
      updatedAt: iso(0),
      state: {
        type: "route",
        pathname: "/player/podcast/episode-1",
        routeKind: "podcast",
      },
    },
  };
}

function mediaSource() {
  return {
    ownerId: "web:unified-player",
    role: "primary",
    attention: "focused",
    updatedAt: iso(20_000),
    contribution: {
      id: "web:unified-player",
      platform: "desktop",
      domain: "media",
      activity: "listening",
      title: "First Light",
      priority: 80,
      updatedAt: iso(20_000),
      resource: {
        type: "podcast_episode",
        id: "episode-1",
        title: "First Light",
      },
      state: {
        type: "media",
        playback: { isPlaying: true, positionSec: 18.5 },
        activeSegment: {
          index: 8,
          startSec: 17,
          endSec: 21,
          text: "The first light arrives.",
        },
        surroundingSegments: [],
      },
    },
  };
}

function replayFact(id, offsetMs, trigger) {
  return {
    id,
    type: "media.segment_replayed.v1",
    domain: "media",
    occurredAt: iso(offsetMs),
    sourceId: "web:unified-player",
    projection: "recent_action_and_pattern",
    resource: {
      type: "podcast_episode",
      id: "episode-1",
      title: "First Light",
    },
    payload: {
      segmentIndex: 8,
      segmentNumber: 9,
      trigger,
      accessToken: "context-inspector-e2e-secret",
    },
  };
}

function frame({
  seq,
  producerId = "desktop-renderer",
  producerPlatform = "desktop",
  instanceId = "renderer-1",
  sources,
  facts,
}) {
  return {
    protocolVersion: 1,
    producer: {
      id: producerId,
      instanceId,
      platform: producerPlatform,
      version: "e2e",
    },
    seq,
    sentAt: iso(seq * 1_000),
    kind: "snapshot",
    sources,
    recentFacts: facts,
  };
}

async function waitForTwoReadyWindows(electronApp) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const windows = electronApp.windows();
    const main = windows.find((page) => page.url().startsWith(BASE_URL));
    const inspector = windows.find((page) =>
      page.url().includes("context-inspector"),
    );
    if (main && inspector) return { main, inspector };
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(
    `Expected main and Context Inspector windows, got: ${electronApp
      .windows()
      .map((page) => page.url())
      .join(", ")}`,
  );
}

async function waitForInspectorState(inspector, matches, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const state = await inspector.evaluate(() =>
      window.noQuitLingoContextInspector.getState(),
    );
    if (matches(state) === true) return state;
    await new Promise((done) => setTimeout(done, 50));
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for Inspector state");
}

async function run() {
  const server = await startFixtureServer();
  const userDataDir = mkdtempSync(
    join(tmpdir(), "noquitlingo-context-inspector-e2e-"),
  );
  writeFileSync(
    join(userDataDir, "desktop-settings.json"),
    JSON.stringify({
      uiLocalePreference: "zh-CN",
      resolvedUiLocale: "zh-CN",
    }),
    "utf8",
  );
  let electronApp;
  let activityContract;
  let runError;

  try {
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        ...(process.platform === "linux" ? ["--ozone-platform=x11"] : []),
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...process.env,
        NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        NOQUITLINGO_DESKTOP_WEB_URL: BASE_URL,
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_TRAY: "false",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "false",
        NOQUITLINGO_DESKTOP_CONTEXT_INSPECTOR: "true",
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    const { main, inspector } = await waitForTwoReadyWindows(electronApp);
    await main.waitForFunction(
      (baseUrl) =>
        window.location.href === `${baseUrl}/` &&
        document.querySelector("#app")?.textContent ===
          "context-inspector-e2e-ready",
      BASE_URL,
      { timeout: 30_000 },
    );
    await inspector.waitForFunction(
      () => Boolean(window.noQuitLingoContextInspector),
      undefined,
      { timeout: 30_000 },
    );
    assert.equal(
      (
        await inspector.evaluate(() =>
          window.noQuitLingoContextInspector.getState(),
        )
      ).uiLocale,
      "zh-CN",
      "initial Inspector IPC state must include the same resolved locale as subscription updates",
    );
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const visible = await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some(
          (win) =>
            win.webContents.getURL().includes("context-inspector") &&
            win.isVisible(),
        ),
      );
      if (visible) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
    activityContract = createActivityContractHarness({ inspector });
    await activityContract.start();
    await assert.rejects(
      waitForInspectorState(inspector, () => false, 100),
      /Timed out waiting for Inspector state/,
      "a false asynchronous IPC result must never satisfy a state wait",
    );

    assert.equal(
      await main.evaluate(() =>
        window.noQuitLingoDesktop.getActivityCaptureEnabled(),
      ),
      true,
      "environment opt-in should enable Context capture",
    );
    assert.equal(
      electronApp.windows().length,
      2,
      "enabled runtime should create exactly one Inspector window",
    );

    const windowAudit = await electronApp.evaluate(
      ({ BrowserWindow, screen }, baseUrl) => {
        const windows = BrowserWindow.getAllWindows().map((win) => ({
          url: win.webContents.getURL(),
          bounds: win.getBounds(),
          backgroundColor: win.getBackgroundColor(),
          movable: win.isMovable(),
          visible: win.isVisible(),
          preferences: win.webContents.getLastWebPreferences(),
        }));
        const mainWindow = windows.find((entry) =>
          entry.url.startsWith(baseUrl),
        );
        const inspectorWindow = windows.find((entry) =>
          entry.url.includes("context-inspector"),
        );
        const display = mainWindow
          ? screen.getDisplayMatching(mainWindow.bounds)
          : screen.getPrimaryDisplay();
        return {
          inspectorWindow,
          workArea: display.workArea,
          displayBounds: display.bounds,
          scaleFactor: display.scaleFactor,
        };
      },
      BASE_URL,
    );
    assert(windowAudit.inspectorWindow, "Inspector BrowserWindow should exist");
    assert.equal(windowAudit.inspectorWindow.preferences.sandbox, true);
    assert.equal(
      windowAudit.inspectorWindow.preferences.contextIsolation,
      true,
    );
    assert.equal(
      windowAudit.inspectorWindow.preferences.nodeIntegration,
      false,
    );
    assert.equal(
      windowAudit.inspectorWindow.backgroundColor,
      "#000000",
      "transparent Inspector background must retain its zero-alpha RGB value",
    );
    assert.equal(
      windowAudit.inspectorWindow.movable,
      // Electron documents this getter as always true on Linux: setMovable
      // is a no-op there. The cross-platform drag/bounds assertions below
      // still verify that Inspector interactions never move the native window.
      process.platform === "linux",
      "Inspector movement capability must match Electron's platform contract",
    );
    assert.equal(
      windowAudit.inspectorWindow.visible,
      true,
      "Inspector must become visible after its renderer and first layout are ready",
    );
    assert.equal(
      await inspector.evaluate(
        () => document.documentElement.dataset.inspectorReady,
      ),
      "true",
      "a visible Inspector must never expose its pre-layout renderer frame",
    );
    const inspectorPreload = readFileSync(
      join(desktopRoot, "out", "preload", "contextInspector.js"),
      "utf8",
    );
    assert.match(inspectorPreload, /noQuitLingoContextInspector/);
    assert.equal(
      inspectorPreload.includes("noQuitLingoDesktop"),
      false,
      "dedicated Inspector preload must not contain the main Desktop bridge",
    );
    assert.equal(
      inspectorPreload.includes("chunks/"),
      false,
      "sandboxed Inspector preload must be a standalone bundle",
    );
    const bounds = windowAudit.inspectorWindow.bounds;
    const workArea = windowAudit.workArea;
    const allowedInitialBounds = [workArea];
    if (
      process.platform === "linux" &&
      windowAudit.scaleFactor === 1 &&
      workArea.width === windowAudit.displayBounds.width &&
      workArea.height === windowAudit.displayBounds.height
    ) {
      // Chromium X11Window::AdjustSizeForDisplay subtracts one physical pixel
      // from both dimensions of a monitor-sized request to avoid fullscreen.
      // This is not a tolerance for shifted windows or arbitrary size drift.
      allowedInitialBounds.push({
        ...workArea,
        width: workArea.width - 1,
        height: workArea.height - 1,
      });
    }
    assert(
      allowedInitialBounds.some((candidate) =>
        isDeepStrictEqual(bounds, candidate),
      ),
      `Inspector must match the work area or Chromium's exact X11 full-display guard: ${JSON.stringify({ bounds, allowedInitialBounds })}`,
    );
    const initialStageBounds = await inspector
      .locator("#interactive")
      .boundingBox();
    assert(initialStageBounds, "collapsed Inspector stage must be visible");
    assert.equal(initialStageBounds.width, EXPECTED_COMPACT_SIZE);
    assert.equal(initialStageBounds.height, EXPECTED_COMPACT_SIZE);
    await inspector.waitForTimeout(250);
    const settledStartupBounds = await electronApp.evaluate(
      ({ BrowserWindow }) => {
        const inspectorWindow = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().includes("context-inspector"),
        );
        if (!inspectorWindow)
          throw new Error("Inspector window is unavailable");
        return inspectorWindow.getBounds();
      },
    );
    assert.deepEqual(
      settledStartupBounds,
      bounds,
      "the visible native overlay must never move during startup",
    );
    assert.deepEqual(
      await inspector.locator("#interactive").boundingBox(),
      initialStageBounds,
      "the first visible Lumen anchor must already be final",
    );

    const rendererAudit = await inspector.evaluate(() => ({
      hasNodeRequire: typeof require !== "undefined",
      hasMainBridge: typeof window.noQuitLingoDesktop !== "undefined",
      inspectorApiKeys: Object.keys(window.noQuitLingoContextInspector).sort(),
      defaultBubbleHidden: document.querySelector("#bubble")?.hidden,
      hasSeparateDragHandle: Boolean(document.querySelector(".drag-handle")),
      lumenIsDragSurface: document
        .querySelector("#lumen")
        ?.hasAttribute("data-window-drag"),
      bubbleIsDragSurface: document
        .querySelector("#bubble")
        ?.hasAttribute("data-window-drag"),
      panelHeaderIsDragSurface: document
        .querySelector(".panel-header")
        ?.hasAttribute("data-window-drag"),
      closeIgnoresDrag: document
        .querySelector("#close")
        ?.hasAttribute("data-window-drag-ignore"),
      lumenCursor: getComputedStyle(document.querySelector("#lumen")).cursor,
      htmlBackground: getComputedStyle(document.documentElement)
        .backgroundColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
    }));
    assert.equal(rendererAudit.hasNodeRequire, false);
    assert.equal(rendererAudit.hasMainBridge, false);
    assert.deepEqual(rendererAudit.inspectorApiKeys, [
      "close",
      "getCursorScreenPoint",
      "getState",
      "ready",
      "setPointerMode",
      "setSurfaceRegions",
      "subscribe",
    ]);
    assert.equal(
      rendererAudit.defaultBubbleHidden,
      true,
      "idle Inspector should show only Lumen until Context arrives",
    );
    assert.equal(rendererAudit.hasSeparateDragHandle, false);
    assert.equal(rendererAudit.lumenIsDragSurface, true);
    assert.equal(rendererAudit.bubbleIsDragSurface, true);
    assert.equal(rendererAudit.panelHeaderIsDragSurface, true);
    assert.equal(rendererAudit.closeIgnoresDrag, true);
    assert.equal(rendererAudit.lumenCursor, "grab");
    assert.equal(rendererAudit.htmlBackground, "rgba(0, 0, 0, 0)");
    assert.equal(rendererAudit.bodyBackground, "rgba(0, 0, 0, 0)");

    const readInspectorBounds = () =>
      electronApp.evaluate(({ BrowserWindow }) => {
        const inspectorWindow = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().includes("context-inspector"),
        );
        if (!inspectorWindow)
          throw new Error("Inspector window is unavailable");
        return inspectorWindow.getBounds();
      });
    const readDragStageBounds = () =>
      inspector.evaluate(() => {
        const bounds = document
          .querySelector("#interactive")
          ?.getBoundingClientRect();
        if (!bounds) throw new Error("Inspector stage is unavailable");
        return {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
        };
      });
    await electronApp.evaluate(({ BrowserWindow }) => {
      const inspectorWindow = BrowserWindow.getAllWindows().find((win) =>
        win.webContents.getURL().includes("context-inspector"),
      );
      if (!inspectorWindow) throw new Error("Inspector window is unavailable");
      inspectorWindow.__contextInspectorBoundsEvents = 0;
      inspectorWindow.__contextInspectorShapes = [];
      inspectorWindow.__contextInspectorInputModes = [];
      const setShape = inspectorWindow.setShape.bind(inspectorWindow);
      inspectorWindow.setShape = (shape) => {
        inspectorWindow.__contextInspectorShapes.push(shape);
        setShape(shape);
      };
      const setIgnore =
        inspectorWindow.setIgnoreMouseEvents.bind(inspectorWindow);
      inspectorWindow.setIgnoreMouseEvents = (...args) => {
        inspectorWindow.__contextInspectorInputModes.push(args);
        setIgnore(...args);
      };
      const recordBoundsEvent = () => {
        inspectorWindow.__contextInspectorBoundsEvents += 1;
      };
      inspectorWindow.on("move", recordBoundsEvent);
      inspectorWindow.on("resize", recordBoundsEvent);
    });
    const lumenBounds = await inspector.locator("#lumen").boundingBox();
    assert(lumenBounds, "Lumen must have visible bounds for direct dragging");
    const controlledCursorStart = await electronApp.evaluate(({ screen }) => {
      globalThis.__contextInspectorOriginalCursorReader =
        screen.getCursorScreenPoint;
      globalThis.__contextInspectorCursorPoint = screen.getCursorScreenPoint();
      screen.getCursorScreenPoint = () => ({
        ...globalThis.__contextInspectorCursorPoint,
      });
      return globalThis.__contextInspectorCursorPoint;
    });
    const setControlledCursorOffset = (x, y) =>
      electronApp.evaluate(
        (_electron, nextPoint) => {
          globalThis.__contextInspectorCursorPoint = nextPoint;
        },
        {
          x: controlledCursorStart.x + x,
          y: controlledCursorStart.y + y,
        },
      );
    const directDragStartBounds = await readInspectorBounds();
    const directDragStartStageBounds = await readDragStageBounds();
    if (process.platform === "win32" || process.platform === "linux") {
      // CDP mouse events bypass native click-through. Move only the OS cursor
      // reader, without a renderer pointerenter, before testing a drag.
      await setControlledCursorOffset(
        bounds.x - controlledCursorStart.x,
        bounds.y - controlledCursorStart.y,
      );
      await inspector.waitForTimeout(100);
      await setControlledCursorOffset(
        bounds.x +
          lumenBounds.x +
          lumenBounds.width / 2 -
          controlledCursorStart.x,
        bounds.y +
          lumenBounds.y +
          lumenBounds.height / 2 -
          controlledCursorStart.y,
      );
      await inspector.waitForTimeout(100);
      assert.equal(
        await electronApp.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()
              .find((w) => w.webContents.getURL().includes("context-inspector"))
              .__contextInspectorInputModes.at(-1)?.[0],
        ),
        false,
        "the visible Lumen must accept the first native click",
      );
      await setControlledCursorOffset(0, 0);
    }
    await inspector.mouse.move(
      lumenBounds.x + lumenBounds.width / 2,
      lumenBounds.y + lumenBounds.height / 2,
    );
    await inspector.waitForTimeout(100);
    await inspector.mouse.down();
    await inspector.waitForTimeout(50);
    await setControlledCursorOffset(-8, -8);
    await inspector.waitForFunction(() =>
      document
        .querySelector("#interactive")
        ?.classList.contains("is-window-dragging"),
    );
    assert.deepEqual(
      await readInspectorBounds(),
      bounds,
      "a held drag should use one fixed transparent work-area overlay",
    );
    for (let step = 1; step <= 8; step += 1) {
      await setControlledCursorOffset(-8 - step * 4, -8 - step * 4);
      await inspector.waitForTimeout(20);
    }
    await inspector.waitForTimeout(250);
    const heldWindowBounds = await readInspectorBounds();
    const heldStageBounds = await readDragStageBounds();
    const heldCursorPoint = await inspector.evaluate(() =>
      window.noQuitLingoContextInspector.getCursorScreenPoint(),
    );
    await inspector.waitForTimeout(750);
    const stationaryWindowBounds = await readInspectorBounds();
    const stationaryStageBounds = await readDragStageBounds();
    const stationaryCursorPoint = await inspector.evaluate(() =>
      window.noQuitLingoContextInspector.getCursorScreenPoint(),
    );
    assert.deepEqual(
      stationaryWindowBounds,
      heldWindowBounds,
      "the native overlay must not move while a drag is held",
    );
    assert.deepEqual(
      stationaryCursorPoint,
      heldCursorPoint,
      "the controlled OS cursor must remain stationary during the hold audit",
    );
    assert.deepEqual(
      stationaryStageBounds,
      heldStageBounds,
      "the visible Lumen must remain stationary with the OS cursor",
    );
    assert.equal(stationaryStageBounds.width, heldStageBounds.width);
    assert.equal(stationaryStageBounds.height, heldStageBounds.height);
    await inspector.evaluate(() => {
      const frames = [];
      let frameRequest = 0;
      let active = true;
      const sample = () => {
        const stage = document.querySelector("#interactive");
        const lumen = document.querySelector("#lumen");
        if (stage && lumen) {
          const stageStyle = getComputedStyle(stage);
          const lumenBounds = lumen.getBoundingClientRect();
          frames.push({
            stageOpacity: stageStyle.opacity,
            stageVisibility: stageStyle.visibility,
            lumen: {
              left: lumenBounds.left,
              top: lumenBounds.top,
              right: lumenBounds.right,
              bottom: lumenBounds.bottom,
              width: lumenBounds.width,
              height: lumenBounds.height,
            },
            viewport: { width: innerWidth, height: innerHeight },
          });
        }
        if (active) frameRequest = requestAnimationFrame(sample);
      };
      sample();
      window.__stopInspectorDropSampling = () => {
        active = false;
        cancelAnimationFrame(frameRequest);
        return frames;
      };
    });
    await inspector.mouse.up();
    await inspector.waitForFunction(
      () =>
        !document
          .querySelector("#interactive")
          ?.classList.contains("is-window-dragging"),
    );
    await electronApp.evaluate(({ screen }) => {
      screen.getCursorScreenPoint =
        globalThis.__contextInspectorOriginalCursorReader;
      delete globalThis.__contextInspectorOriginalCursorReader;
      delete globalThis.__contextInspectorCursorPoint;
    });
    const directDragEndBounds = await readInspectorBounds();
    const directDragEndStageBounds = await readDragStageBounds();
    assert.deepEqual(
      directDragEndBounds,
      directDragStartBounds,
      "dropping must not resize or move the native overlay",
    );
    await inspector.waitForTimeout(100);
    const dropFrames = await inspector.evaluate(() => {
      const frames = window.__stopInspectorDropSampling?.() ?? [];
      delete window.__stopInspectorDropSampling;
      return frames;
    });
    assert(
      dropFrames.length >= 2,
      "drop continuity audit must observe multiple rendered frames",
    );
    for (const frame of dropFrames) {
      assert.equal(
        frame.stageOpacity,
        "1",
        "the Inspector surface must not blink during drop",
      );
      assert.notEqual(
        frame.stageVisibility,
        "hidden",
        "the Inspector surface must remain visible during drop",
      );
      assert(frame.lumen.width > 0 && frame.lumen.height > 0);
      assert(frame.lumen.left >= -0.5 && frame.lumen.top >= -0.5);
      assert(frame.lumen.right <= frame.viewport.width + 0.5);
      assert(frame.lumen.bottom <= frame.viewport.height + 0.5);
    }
    assert.notEqual(
      directDragEndStageBounds.x,
      directDragStartStageBounds.x,
      "dropping the directly dragged Lumen must commit its horizontal position",
    );
    assert(
      directDragEndStageBounds.y < directDragStartStageBounds.y,
      "dragging the Lumen upward must commit a smaller stage y coordinate",
    );
    assert.equal(
      await inspector.locator("#panel").isHidden(),
      true,
      "a Lumen drag gesture must not toggle the panel",
    );
    await inspector.locator("#lumen").click();
    assert.equal(
      await inspector.locator("#panel").isHidden(),
      false,
      "a regular Lumen click must still toggle the panel",
    );
    await inspector.waitForTimeout(100);
    assert.equal(
      (await readDragStageBounds()).height,
      Math.min(
        EXPECTED_EXPANDED_HEIGHT,
        bounds.height - INSPECTOR_MARGIN_DIP * 2,
      ),
      "expanded Inspector should retain the requested 1240px panel height",
    );
    await inspector.locator("#lumen").click();
    assert.equal(await inspector.locator("#panel").isHidden(), true);
    await inspector.waitForTimeout(100);
    assert.equal(
      (await readDragStageBounds()).height,
      EXPECTED_COMPACT_SIZE,
      "collapsing the panel should restore compact stage geometry",
    );
    assert.equal(
      await electronApp.evaluate(({ BrowserWindow }) => {
        const inspectorWindow = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().includes("context-inspector"),
        );
        return inspectorWindow?.__contextInspectorBoundsEvents ?? -1;
      }),
      0,
      "dragging and layout changes must produce zero native bounds events",
    );

    if (process.platform === "win32" || process.platform === "linux") {
      const input = await electronApp.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes("context-inspector"),
        );
        return {
          shapes: win.__contextInspectorShapes,
          modes: win.__contextInspectorInputModes,
        };
      });
      assert.deepEqual(
        input.shapes,
        [],
        "Inspector input policy must never clip the transparent renderer",
      );
      assert(
        input.modes.some((args) => args[0] === false),
        "a held Inspector drag must retain native mouse input",
      );
      assert(
        input.modes.some((args) => args[0] === true),
        "dropping outside visible Inspector surfaces must restore passthrough",
      );
      assert(
        input.modes.every((args) => args[1]?.forward !== true),
        "Hit-tested overlays must not forward invisible hover to the renderer",
      );
    }

    const publish = (payload) =>
      main.evaluate((nextFrame) => {
        window.noQuitLingoDesktop.publishActivityFrame(nextFrame);
      }, payload);
    // Anchor activity to the hub clock after startup and the drag audit.
    baseTime = await electronApp.evaluate(() => Date.now() - 20_000);
    const route = routeSource();
    const media = mediaSource();
    const first = replayFact("replay-1", 0, "button");
    const second = replayFact("replay-2", 10_000, "keyboard");
    const third = replayFact("replay-3", 20_000, "seek");
    const preActivityLumenBounds = await inspector
      .locator("#lumen")
      .boundingBox();
    assert(preActivityLumenBounds, "pre-activity Lumen bounds must be visible");

    await publish(
      frame({
        seq: 1,
        producerId: "spoofed-renderer",
        producerPlatform: "browser",
        sources: [route, media],
        facts: [first],
      }),
    );
    await waitForInspectorState(
      inspector,
      (state) =>
        state.diagnostics.lastRejectionReason === "producer_identity_mismatch",
    );

    const replayContract = await activityContract.act(
      "replaying one media segment three times",
      async () => {
        await publish(
          frame({ seq: 1, sources: [route, media], facts: [first] }),
        );
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 900));
        await publish(
          frame({ seq: 2, sources: [route, media], facts: [second, first] }),
        );
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 900));
        await publish(
          frame({
            seq: 3,
            sources: [route, media],
            facts: [third, second, first],
          }),
        );
      },
      {
        primary: {
          sourceId: "web:unified-player",
          domain: "media",
          activity: "listening",
          resourceId: "episode-1",
        },
        factTypes: ["media.segment_replayed.v1"],
        recentItemTypes: ["media.segment_repeated.v1"],
      },
    );
    assert.equal(replayContract.delta.newFacts.length, 3);

    await waitForInspectorState(inspector, (state) => {
      return (
        state.context.ongoing.primary?.source.sourceId ===
          "web:unified-player" &&
        state.recentFacts.length === 3 &&
        state.context.recent.find(
          (item) => item.type === "media.segment_repeated.v1",
        )?.payload?.count === 3 &&
        state.uiLocale === "zh-CN" &&
        state.narration?.message?.id === "activity:recent.media.segmentRepeated"
      );
    });

    const derivedState = await inspector.evaluate(() =>
      window.noQuitLingoContextInspector.getState(),
    );
    assert.equal(
      Object.hasOwn(derivedState, "narrationHistory"),
      false,
      "Inspector state must not retain a duplicate narration history",
    );
    assert.equal(
      Object.hasOwn(derivedState.narration ?? {}, "text"),
      false,
      "Inspector narration must remain locale-neutral until rendering",
    );
    assert.equal(
      Object.hasOwn(derivedState.context, "recentBehaviors"),
      false,
      "Consumer state must expose recent items through the clean-cut contract",
    );
    assert(
      derivedState.diagnostics.sanitizerDroppedFieldCount >= 3,
      "sanitizer diagnostics should expose removed unsafe fields",
    );
    assert.equal(
      Object.hasOwn(derivedState.recentFacts[0].payload, "accessToken"),
      false,
      "unsafe Activity fields must be removed before Hub storage",
    );

    // Hub state is delivered independently of the renderer's asynchronous i18n
    // work. Measure only after the expected narration has reached the DOM.
    await inspector.waitForFunction(
      () =>
        document.querySelector("#bubble")?.textContent ===
          "40 秒内重复回听同一片段 3 次" &&
        document.querySelector("#bubble")?.hidden === false &&
        document.querySelector("#interactive")?.dataset.layout === "narration",
      undefined,
      { timeout: 5_000 },
    );
    const narrationBounds = await readDragStageBounds();
    assert.equal(narrationBounds.width, 420);
    assert.equal(
      narrationBounds.height,
      EXPECTED_NARRATION_HEIGHT,
      "a visible narration should use a short stage instead of the expanded canvas",
    );
    assert.deepEqual(
      await inspector.locator("#lumen").boundingBox(),
      preActivityLumenBounds,
      "late startup Activity must not move the visible Lumen anchor",
    );
    assert.deepEqual(
      await readInspectorBounds(),
      bounds,
      "narration must not resize the native overlay",
    );

    await inspector.evaluate(() => document.querySelector("#lumen")?.click());
    await inspector.waitForFunction(
      () =>
        document.querySelector("#panel")?.hidden === false &&
        document
          .querySelector("#ongoing")
          ?.textContent?.includes("正在收听《First Light》") &&
        Number(document.querySelector("#recent-count")?.textContent) >= 4 &&
        document
          .querySelector("#recent")
          ?.textContent?.includes("重复回听同一片段 3 次") &&
        !document.querySelector("#recent")?.textContent?.includes(".v1") &&
        !document
          .querySelector("#recent")
          ?.textContent?.includes("回听了第 9 个片段") &&
        document.querySelector("#bubble")?.textContent ===
          "40 秒内重复回听同一片段 3 次" &&
        document.querySelector("#bubble")?.hidden === false,
    );
    await inspector.evaluate(() => {
      const advanced = document.querySelector("details.advanced");
      if (advanced instanceof HTMLDetailsElement) advanced.open = true;
    });
    await inspector.waitForFunction(
      () =>
        document.querySelector("#sources")?.textContent?.includes("pathname") &&
        document
          .querySelector("#sources")
          ?.textContent?.includes("activeSegment") &&
        document
          .querySelector("#producers")
          ?.textContent?.includes("instance=renderer-1") &&
        document
          .querySelector("#recent-details")
          ?.textContent?.includes("media.segment_repeated.v1") &&
        document
          .querySelector("#facts")
          ?.textContent?.includes("media.segment_replayed.v1"),
    );
    const expandedBounds = await readDragStageBounds();
    assert.equal(
      expandedBounds.height,
      Math.min(
        EXPECTED_EXPANDED_HEIGHT,
        bounds.height - INSPECTOR_MARGIN_DIP * 2,
      ),
    );
    assert.equal(
      await electronApp.evaluate(({ BrowserWindow }) => {
        const inspectorWindow = BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().includes("context-inspector"),
        );
        return inspectorWindow?.__contextInspectorBoundsEvents ?? -1;
      }),
      0,
      "late Activity, narration, and expansion must produce zero native bounds events",
    );
    const panelMetrics = await inspector.evaluate(() => {
      const panel = document.querySelector("#panel");
      const stage = document.querySelector(".stage");
      if (!(panel instanceof HTMLElement) || !(stage instanceof HTMLElement)) {
        throw new Error("Context Inspector panel or stage is unavailable");
      }
      const stageStyle = getComputedStyle(stage);
      return {
        height: panel.getBoundingClientRect().height,
        maxHeight: getComputedStyle(panel).maxHeight,
        scrollHeight: panel.scrollHeight,
        // Percentage max-height resolves against the stage's content box,
        // not the viewport (which also includes its outer gap and padding).
        stageContentHeight:
          stage.clientHeight -
          parseFloat(stageStyle.paddingTop) -
          parseFloat(stageStyle.paddingBottom),
      };
    });
    assert(
      panelMetrics.maxHeight.includes(`${EXPECTED_PANEL_MAX_HEIGHT}px`),
      `expanded panel should use a ${EXPECTED_PANEL_MAX_HEIGHT}px maximum height; got ${panelMetrics.maxHeight}`,
    );
    const expectedVisiblePanelHeight = Math.min(
      EXPECTED_PANEL_MAX_HEIGHT,
      panelMetrics.stageContentHeight - 150,
    );
    if (panelMetrics.scrollHeight >= expectedVisiblePanelHeight) {
      assert.equal(
        panelMetrics.height,
        expectedVisiblePanelHeight,
        "expanded panel should use all available capped height when its content overflows",
      );
    }

    const screenshotPath = process.env.NOQUITLINGO_CONTEXT_INSPECTOR_SCREENSHOT;
    if (screenshotPath) {
      await inspector.screenshot({
        path: resolve(screenshotPath),
        omitBackground: true,
      });
      process.stdout.write(`Context Inspector screenshot: ${screenshotPath}\n`);
    }
    await inspector.waitForFunction(
      () => document.querySelector("#bubble")?.hidden === true,
      undefined,
      { timeout: 10_000 },
    );

    await inspector.evaluate(() => window.noQuitLingoContextInspector.close());
    assert.equal(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((win) => win.webContents.getURL().includes("context-inspector"))
          ?.isVisible(),
      ),
      false,
      "a forced Inspector should hide when its close control is used",
    );
    const applicationMenuHasInspectorControls = await electronApp.evaluate(
      ({ Menu }) =>
        Boolean(
          Menu.getApplicationMenu()?.getMenuItemById(
            "context-inspector-enabled",
          ) ||
          Menu.getApplicationMenu()?.getMenuItemById("context-inspector-show"),
        ),
    );
    assert.equal(
      applicationMenuHasInspectorControls,
      false,
      "Context Inspector controls should live in the tray, not the View menu",
    );
    await electronApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((win) => win.webContents.getURL().includes("context-inspector"))
        ?.showInactive();
    });
    await waitForInspectorState(inspector, (state) => {
      return (
        state.recentFacts.length === 3 &&
        state.context.recent.find(
          (item) => item.type === "media.segment_repeated.v1",
        )?.payload?.count === 3
      );
    });
    assert.equal(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((win) => win.webContents.getURL().includes("context-inspector"))
          ?.isVisible(),
      ),
      true,
      "showing the hidden Inspector should preserve Hub state",
    );

    await publish(
      frame({
        seq: 3,
        sources: [route, media],
        facts: [third, second, first],
      }),
    );
    await waitForInspectorState(
      inspector,
      (state) => state.diagnostics.duplicateFrameCount === 1,
    );
    assert.equal(
      (
        await inspector.evaluate(() =>
          window.noQuitLingoContextInspector.getState(),
        )
      ).context.recent.find((item) => item.type === "media.segment_repeated.v1")
        ?.payload?.count,
      3,
      "re-sent frames must not increment the derived replay count",
    );

    await activityContract.act(
      "replacing the renderer with route-only Activity",
      async () => {
        await publish(
          frame({
            seq: 1,
            instanceId: "renderer-2",
            sources: [route],
            facts: [],
          }),
        );
        await publish(
          frame({
            seq: 4,
            instanceId: "renderer-1",
            sources: [route, media],
            facts: [],
          }),
        );
      },
      {
        coverageGapActive: true,
        assert: ({ after }) =>
          after.diagnostics.retiredInstanceFrameCount === 1,
      },
    );
    await waitForInspectorState(inspector, (state) => {
      return (
        state.coverageGap.active &&
        state.diagnostics.retiredInstanceFrameCount === 1
      );
    });

    const logPath = join(userDataDir, "logs", "desktop-main.log");
    if (existsSync(logPath)) {
      assert.equal(
        readFileSync(logPath, "utf8").includes("context-inspector-e2e-secret"),
        false,
        "Context payload must never be written to Desktop logs",
      );
    }

    process.stdout.write("Context Inspector E2E passed.\n");
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    if (runError) {
      const logPath = join(userDataDir, "logs", "desktop-main.log");
      if (existsSync(logPath)) {
        process.stderr.write("--- desktop-main.log ---\n");
        process.stderr.write(readFileSync(logPath, "utf8"));
        process.stderr.write("--- end desktop-main.log ---\n");
      }
    }
    await activityContract?.stop();
    if (electronApp) await electronApp.close();
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(userDataDir, { force: true, recursive: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
