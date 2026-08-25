import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { createActivityContractHarness } from "./context-contract-harness.mjs";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";
const PORT = 4178;
const BASE_URL = `http://${HOST}:${PORT}`;
const BASE_TIME = Date.now() - 20_000;
const EXPECTED_INSPECTOR_HEIGHT = 1_240;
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
  return new Date(BASE_TIME + offsetMs).toISOString();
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

async function run() {
  const server = await startFixtureServer();
  const userDataDir = mkdtempSync(
    join(tmpdir(), "lumoralingo-context-inspector-e2e-"),
  );
  let electronApp;
  let activityContract;
  let runError;

  try {
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...process.env,
        LUMORALINGO_DESKTOP_WEB_URL: BASE_URL,
        LUMORALINGO_DESKTOP_BACKEND_MODE: "off",
        LUMORALINGO_DESKTOP_AUTO_UPDATE: "false",
        LUMORALINGO_DESKTOP_TRAY: "false",
        LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "false",
        LUMORALINGO_DESKTOP_CONTEXT_INSPECTOR: "true",
        LUMORALINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        LUMORALINGO_DESKTOP_USER_DATA_DIR: userDataDir,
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
      () => Boolean(window.lumoraContextInspector),
      undefined,
      { timeout: 30_000 },
    );
    activityContract = createActivityContractHarness({ inspector });
    await activityContract.start();

    assert.equal(
      await main.evaluate(() =>
        window.lumoraDesktop.getActivityCaptureEnabled(),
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
        return { inspectorWindow, workArea: display.workArea };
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
    const inspectorPreload = readFileSync(
      join(desktopRoot, "out", "preload", "contextInspector.js"),
      "utf8",
    );
    assert.match(inspectorPreload, /lumoraContextInspector/);
    assert.equal(
      inspectorPreload.includes("lumoraDesktop"),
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
    assert.equal(
      bounds.height,
      Math.min(
        EXPECTED_INSPECTOR_HEIGHT,
        Math.max(320, workArea.height - INSPECTOR_MARGIN_DIP * 2),
      ),
      "Inspector should use the requested doubled height within the display work area",
    );
    assert(bounds.x >= workArea.x && bounds.y >= workArea.y);
    assert(bounds.x + bounds.width <= workArea.x + workArea.width);
    assert(bounds.y + bounds.height <= workArea.y + workArea.height);

    const rendererAudit = await inspector.evaluate(() => ({
      hasNodeRequire: typeof require !== "undefined",
      hasMainBridge: typeof window.lumoraDesktop !== "undefined",
      inspectorApiKeys: Object.keys(window.lumoraContextInspector).sort(),
      defaultBubbleHidden: document.querySelector("#bubble")?.hidden,
      htmlBackground: getComputedStyle(document.documentElement)
        .backgroundColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
    }));
    assert.equal(rendererAudit.hasNodeRequire, false);
    assert.equal(rendererAudit.hasMainBridge, false);
    assert.deepEqual(rendererAudit.inspectorApiKeys, [
      "close",
      "getState",
      "setPointerMode",
      "subscribe",
    ]);
    assert.equal(
      rendererAudit.defaultBubbleHidden,
      true,
      "idle Inspector should show only Lumen until Context arrives",
    );
    assert.equal(rendererAudit.htmlBackground, "rgba(0, 0, 0, 0)");
    assert.equal(rendererAudit.bodyBackground, "rgba(0, 0, 0, 0)");

    const publish = (payload) =>
      main.evaluate((nextFrame) => {
        window.lumoraDesktop.publishActivityFrame(nextFrame);
      }, payload);
    const route = routeSource();
    const media = mediaSource();
    const first = replayFact("replay-1", 0, "button");
    const second = replayFact("replay-2", 10_000, "keyboard");
    const third = replayFact("replay-3", 20_000, "seek");

    await publish(
      frame({
        seq: 1,
        producerId: "spoofed-renderer",
        producerPlatform: "browser",
        sources: [route, media],
        facts: [first],
      }),
    );
    await inspector.waitForFunction(
      async () =>
        (await window.lumoraContextInspector.getState()).diagnostics
          .lastRejectionReason === "producer_identity_mismatch",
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

    await inspector.waitForFunction(
      async () => {
        const state = await window.lumoraContextInspector.getState();
        return (
          state.context.ongoing.primary?.source.sourceId ===
            "web:unified-player" &&
          state.recentFacts.length === 3 &&
          state.context.recent.find(
            (item) => item.type === "media.segment_repeated.v1",
          )?.payload?.count === 3 &&
          state.narration?.text === "40 秒内重复回听同一片段 3 次"
        );
      },
      undefined,
      { timeout: 5_000 },
    );

    const derivedState = await inspector.evaluate(() =>
      window.lumoraContextInspector.getState(),
    );
    assert.equal(
      Object.hasOwn(derivedState, "narrationHistory"),
      false,
      "Inspector state must not retain a duplicate narration history",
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
    const panelMetrics = await inspector.evaluate(() => {
      const panel = document.querySelector("#panel");
      if (!(panel instanceof HTMLElement)) {
        throw new Error("Context Inspector panel is unavailable");
      }
      return {
        height: panel.getBoundingClientRect().height,
        maxHeight: getComputedStyle(panel).maxHeight,
        scrollHeight: panel.scrollHeight,
        viewportHeight: window.innerHeight,
      };
    });
    assert(
      panelMetrics.maxHeight.includes(`${EXPECTED_PANEL_MAX_HEIGHT}px`),
      `expanded panel should use a ${EXPECTED_PANEL_MAX_HEIGHT}px maximum height; got ${panelMetrics.maxHeight}`,
    );
    const expectedVisiblePanelHeight = Math.min(
      EXPECTED_PANEL_MAX_HEIGHT,
      panelMetrics.viewportHeight - 150,
    );
    if (panelMetrics.scrollHeight >= expectedVisiblePanelHeight) {
      assert.equal(
        panelMetrics.height,
        expectedVisiblePanelHeight,
        "expanded panel should use all available capped height when its content overflows",
      );
    }

    const screenshotPath = process.env.LUMORALINGO_CONTEXT_INSPECTOR_SCREENSHOT;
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
      { timeout: 6_000 },
    );

    await inspector.evaluate(() => window.lumoraContextInspector.close());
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
    await inspector.waitForFunction(async () => {
      const state = await window.lumoraContextInspector.getState();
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
    await inspector.waitForFunction(
      async () =>
        (await window.lumoraContextInspector.getState()).diagnostics
          .duplicateFrameCount === 1,
    );
    assert.equal(
      (
        await inspector.evaluate(() => window.lumoraContextInspector.getState())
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
    await inspector.waitForFunction(
      async () => {
        const state = await window.lumoraContextInspector.getState();
        return (
          state.coverageGap.active &&
          state.diagnostics.retiredInstanceFrameCount === 1
        );
      },
      undefined,
      { timeout: 5_000 },
    );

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
