import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");
const seekBurstWindowMs = 650;

function readRequestJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function startFixtureServer() {
  const analyticsBatches = [];
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Podcast Intensive Analytics Electron E2E</title>
  </head>
  <body tabindex="-1">
    <main id="app">podcast-intensive-analytics-ready</main>
    <script>
      const events = [];
      const baseEvent = {
        event_name: "podcast_intensive_control",
        event_version: 1,
        module: "podcast",
        source: "desktop",
        source_type: "podcast",
        content_id: "electron-fixture-episode",
        session_id: "electron-session",
      };
      const seekBurstWindowMs = ${seekBurstWindowMs};
      const segments = [
        {
          id: "electron-segment-0",
          index: 0,
          start: 0,
          end: 5,
          sentence: "Analytics tracking begins with a clear fixture sentence.",
        },
        {
          id: "electron-segment-1",
          index: 1,
          start: 5,
          end: 13,
          sentence: "Desktop listeners can rewind when the phrase feels difficult.",
        },
        {
          id: "electron-segment-2",
          index: 2,
          start: 13,
          end: 20,
          sentence: "Quick Jump captures the exact word the learner inspected.",
        },
      ];
      let activeSegmentIndex = 1;
      let positionSeconds = 8;
      let isPlaying = true;
      let pendingSeekBurst = null;
      let pendingSeekTimer = 0;

      function currentSegment() {
        return segments[activeSegmentIndex] || segments[0];
      }

      function advanceClock(deltaSeconds) {
        const segment = currentSegment();
        positionSeconds = Math.min(
          segments[segments.length - 1].end,
          Math.max(0, positionSeconds + deltaSeconds),
        );
        const nextIndex = segments.findIndex(
          (candidate) =>
            positionSeconds >= candidate.start &&
            positionSeconds < candidate.end,
        );
        activeSegmentIndex = nextIndex >= 0 ? nextIndex : segment.index;
      }

      function pushControl(action, attributes) {
        const segment = currentSegment();
        events.push({
          ...baseEvent,
          action,
          position_seconds: Math.round(positionSeconds * 1000) / 1000,
          client_event_id: crypto.randomUUID(),
          dedupe_key: crypto.randomUUID(),
          occurred_at: new Date().toISOString(),
          attributes: {
            segment_id: segment.id,
            segment_index: segment.index,
            sentence_text: segment.sentence,
            ...attributes,
          },
        });
      }

      function flushSeekBurst() {
        if (!pendingSeekBurst) return;
        window.clearTimeout(pendingSeekTimer);
        const burst = pendingSeekBurst;
        pendingSeekBurst = null;
        pushControl(burst.deltaSeconds < 0 ? "seek_backward" : "seek_forward", {
          input_method: "keyboard",
          key: burst.key,
          from_position_seconds: burst.fromPosition,
          to_position_seconds: burst.toPosition,
          delta_seconds: burst.deltaSeconds,
          repeat_count: burst.repeatCount,
        });
      }

      function recordKeyboardSeek(key, stepSeconds) {
        const fromPosition = positionSeconds;
        positionSeconds = Math.max(0, Math.min(20, positionSeconds + stepSeconds));
        const sameDirection =
          pendingSeekBurst &&
          Math.sign(pendingSeekBurst.deltaSeconds) === Math.sign(stepSeconds);
        if (!sameDirection) {
          flushSeekBurst();
          pendingSeekBurst = {
            key,
            fromPosition,
            toPosition: positionSeconds,
            deltaSeconds: stepSeconds,
            repeatCount: 1,
          };
        } else {
          pendingSeekBurst.toPosition = positionSeconds;
          pendingSeekBurst.deltaSeconds += stepSeconds;
          pendingSeekBurst.repeatCount += 1;
        }
        window.clearTimeout(pendingSeekTimer);
        pendingSeekTimer = window.setTimeout(flushSeekBurst, seekBurstWindowMs);
      }

      window.addEventListener("keydown", (event) => {
        if (event.key === "ArrowLeft") {
          recordKeyboardSeek(event.key, -2);
          event.preventDefault();
          return;
        }
        if (event.key === "ArrowRight") {
          recordKeyboardSeek(event.key, 2);
          event.preventDefault();
          return;
        }
        if (event.key === "ArrowUp") {
          flushSeekBurst();
          const fromSegment = currentSegment();
          activeSegmentIndex = Math.max(0, activeSegmentIndex - 1);
          positionSeconds = currentSegment().start;
          pushControl("sentence_prev", {
            input_method: "keyboard",
            key: event.key,
            from_segment_id: fromSegment.id,
            from_segment_index: fromSegment.index,
            to_segment_id: currentSegment().id,
            to_segment_index: currentSegment().index,
          });
          event.preventDefault();
          return;
        }
        if (event.key === "ArrowDown") {
          flushSeekBurst();
          const fromSegment = currentSegment();
          activeSegmentIndex = Math.min(segments.length - 1, activeSegmentIndex + 1);
          positionSeconds = currentSegment().start;
          pushControl("sentence_next", {
            input_method: "keyboard",
            key: event.key,
            from_segment_id: fromSegment.id,
            from_segment_index: fromSegment.index,
            to_segment_id: currentSegment().id,
            to_segment_index: currentSegment().index,
          });
          event.preventDefault();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          flushSeekBurst();
          const segment = currentSegment();
          pushControl("quick_jump_lookup", {
            input_method: "keyboard",
            key: "Enter",
            term: "analytics",
            key_word: "analytics",
            label: "analytics",
            source_term: "Analytics",
            source_segment_id: segment.id,
            source_segment_index: segment.index,
            sentence_text: segment.sentence,
          });
          event.preventDefault();
          return;
        }
        if (event.key === " ") {
          flushSeekBurst();
          const wasPlaying = isPlaying;
          isPlaying = !isPlaying;
          pushControl("pause", {
            input_method: "keyboard",
            key: event.key,
            was_playing: wasPlaying,
            next_playing: isPlaying,
          });
          event.preventDefault();
          return;
        }
        if (event.key === "m" || event.key === "M") {
          flushSeekBurst();
          pushControl("mark_unclear", {
            input_method: "keyboard",
            key: event.key,
            sentence_index: currentSegment().index,
            mark_start_seconds: currentSegment().start,
            mark_end_seconds: currentSegment().end,
            replay_start_seconds: Math.max(0, positionSeconds - 4),
          });
          event.preventDefault();
        }
      }, true);

      window.__advancePodcastClock = (deltaSeconds) => {
        advanceClock(Number(deltaSeconds) || 0);
        return positionSeconds;
      };

      window.__flushPodcastAnalytics = async () => {
        flushSeekBurst();
        const response = await fetch("/api/analytics/events/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ events }),
        });
        return response.ok;
      };
    </script>
  </body>
</html>`;

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "POST" && req.url === "/api/analytics/events/batch") {
        analyticsBatches.push(await readRequestJson(req));
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(
          JSON.stringify({
            accepted: analyticsBatches.at(-1)?.events?.length || 0,
            deduped: 0,
            rejected: 0,
            errors: [],
          }),
        );
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String(error?.stack || error));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Fixture server did not expose a TCP port"));
        return;
      }
      resolve({
        server,
        analyticsBatches,
        baseUrl: `http://${HOST}:${address.port}`,
      });
    });
  });
}

async function run() {
  const { server, analyticsBatches, baseUrl } = await startFixtureServer();
  const userDataDir = mkdtempSync(
    join(tmpdir(), "noquitlingo-desktop-podcast-analytics-"),
  );
  let electronApp;
  let runError;

  try {
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        "--disable-gpu",
        "--disable-gpu-compositing",
        "--disable-software-rasterizer",
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...process.env,
        NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        NOQUITLINGO_DESKTOP_WEB_URL: baseUrl,
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_TRAY: "false",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    const window = await electronApp.firstWindow();
    await window.waitForFunction(
      (targetUrl) =>
        window.location.href === `${targetUrl}/` &&
        document.querySelector("#app")?.textContent ===
          "podcast-intensive-analytics-ready",
      baseUrl,
      { timeout: 30000 },
    );

    const runtimeInfo = await window.evaluate(async () =>
      window.noQuitLingoDesktop?.getRuntimeInfo
        ? window.noQuitLingoDesktop.getRuntimeInfo()
        : null,
    );
    assert(runtimeInfo, "runtime info should be exposed through preload");
    assert.equal(runtimeInfo.appUrl, baseUrl);

    await window.bringToFront();
    await window.evaluate(() => document.body.focus());
    const advancedPosition = await window.evaluate(() =>
      window.__advancePodcastClock(1.25),
    );
    assert(
      advancedPosition > 8,
      "fixture should support deterministic playback time progression",
    );
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowUp");
    await window.keyboard.press("Space");
    await window.keyboard.press("Control+Enter");
    await window.keyboard.press("m");

    const flushed = await window.evaluate(() =>
      window.__flushPodcastAnalytics(),
    );
    assert.equal(flushed, true, "fixture analytics flush should succeed");

    const events = analyticsBatches.flatMap((batch) => batch.events || []);
    const actions = events.map((event) => event.action);
    assert.deepEqual(actions, [
      "seek_backward",
      "sentence_prev",
      "pause",
      "quick_jump_lookup",
      "mark_unclear",
    ]);

    for (const event of events) {
      assert.equal(event.event_name, "podcast_intensive_control");
      assert.equal(event.module, "podcast");
      assert.equal(event.source, "desktop");
      assert.equal(event.source_type, "podcast");
      assert.equal(event.content_id, "electron-fixture-episode");
      assert.equal(event.session_id, "electron-session");
      assert.equal(event.attributes.input_method, "keyboard");
      assert.equal(typeof event.attributes.segment_id, "string");
      assert.equal(typeof event.attributes.segment_index, "number");
      assert.equal(typeof event.attributes.sentence_text, "string");
      assert.equal(Number.isFinite(event.position_seconds), true);
    }

    const seekEvent = events.find((event) => event.action === "seek_backward");
    assert.equal(seekEvent.attributes.key, "ArrowLeft");
    assert.equal(seekEvent.attributes.repeat_count, 2);
    assert.equal(seekEvent.attributes.delta_seconds, -4);
    assert.equal(
      seekEvent.attributes.from_position_seconds >
        seekEvent.attributes.to_position_seconds,
      true,
    );

    const sentenceEvent = events.find(
      (event) => event.action === "sentence_prev",
    );
    assert.equal(
      sentenceEvent.attributes.from_segment_id,
      "electron-segment-1",
    );
    assert.equal(sentenceEvent.attributes.to_segment_id, "electron-segment-0");

    const quickJumpEvent = events.find(
      (event) => event.action === "quick_jump_lookup",
    );
    assert.equal(quickJumpEvent.attributes.term, "analytics");
    assert.equal(quickJumpEvent.attributes.key_word, "analytics");
    assert.equal(
      quickJumpEvent.attributes.source_segment_id,
      "electron-segment-0",
    );

    const unclearEvent = events.find(
      (event) => event.action === "mark_unclear",
    );
    assert.equal(unclearEvent.attributes.mark_start_seconds, 0);
    assert.equal(unclearEvent.attributes.mark_end_seconds, 5);

    process.stdout.write("Desktop podcast intensive analytics E2E passed.\n");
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
      } else {
        process.stderr.write(`Desktop log not found at ${logPath}\n`);
      }
    }
    if (electronApp) {
      await electronApp.close();
    }
    await new Promise((resolve) => server.close(resolve));
    rmSync(userDataDir, { force: true, recursive: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
