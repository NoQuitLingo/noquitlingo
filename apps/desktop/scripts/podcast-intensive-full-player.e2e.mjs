import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";
import { verifyPodcastIntensiveInteractions } from "./podcast-intensive-interactions.mjs";

const HOST = "127.0.0.1";
const podcastEpisodeId = "9319";
const podcastTitle = "Desktop Full Player Analytics";
const publisherAudioUrl = "https://media.example.test/desktop-podcast.mp3";
const contentRevision = "a".repeat(64);
const podcastSegments = [
  {
    type: "audio_segment",
    text: "Analytics tracking begins with a clear opening sentence.",
    sentences: ["Analytics tracking begins with a clear opening sentence."],
    start_time: 0,
    end_time: 4,
  },
  {
    type: "audio_segment",
    text: "Listeners can rewind when this phrase feels difficult.",
    sentences: ["Listeners can rewind when this phrase feels difficult."],
    start_time: 4,
    end_time: 9,
  },
  {
    type: "audio_segment",
    text: "The final sentence gives the fixture a stable ending.",
    sentences: ["The final sentence gives the fixture a stable ending."],
    start_time: 9,
    end_time: 14,
  },
  ...Array.from({ length: 40 }, (_, index) => ({
    type: "audio_segment",
    text: `Additional listening sentence ${index + 1} keeps the transcript scrollable.`,
    sentences: [
      `Additional listening sentence ${index + 1} keeps the transcript scrollable.`,
    ],
    start_time: 14 + index * 4,
    end_time: 18 + index * 4,
  })),
];

const studyLogMarks = Array.from({ length: 95 }, (_, time) => {
  const sentenceIndex = podcastSegments.findIndex(
    (segment) => segment.start_time <= time && segment.end_time > time,
  );
  return {
    key: `study-log-${time}`,
    sentence: podcastSegments[sentenceIndex].text,
    sentence_index: sentenceIndex,
    source_id: `podcast:${podcastEpisodeId}:${sentenceIndex}`,
    start_time: time,
    end_time: time + 0.5,
  };
});

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const workspaceRoot = resolve(desktopRoot, "..", "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");
const webDistRoot = join(workspaceRoot, "apps", "web", "dist");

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

function sendJson(res, json, status = 200, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(json));
}

function sendNoContent(res) {
  res.writeHead(204, {
    "Cache-Control": "no-store",
  });
  res.end();
}

function isInsideRoot(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

function resolveStaticFilePath(root, pathname) {
  const decodedPath = decodeURIComponent(pathname);
  const relativePath = decodedPath === "/" ? "./index.html" : `.${decodedPath}`;
  let candidate = resolve(root, relativePath);
  if (!isInsideRoot(root, candidate)) {
    return null;
  }

  if (existsSync(candidate) && statSync(candidate).isDirectory()) {
    candidate = join(candidate, "index.html");
  }

  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }

  return join(root, "index.html");
}

async function handleApiRoute(req, res, url, state) {
  const method = req.method || "GET";

  // Match the local-first bootstrap contracts used by the current Web player.
  if (method === "GET") {
    if (
      [
        "/api/podcast/playlists",
        "/api/podcast/favorites",
        "/api/podcast/recently-played",
      ].includes(url.pathname)
    ) {
      sendJson(res, []);
      return true;
    }
    if (url.pathname === "/api/podcast/favorites/ids") {
      sendJson(res, { episode_ids: [] });
      return true;
    }
    if (
      ["/api/content/uploads/sessions", "/api/settings/wordbooks"].includes(
        url.pathname,
      )
    ) {
      sendJson(res, { items: [] });
      return true;
    }
    if (url.pathname === "/api/content/notes/sync") {
      sendJson(res, { items: [], next_id: null });
      return true;
    }
    if (url.pathname === "/api/content/local-source-library") {
      sendJson(res, { schema_version: "1.0", sources: [] });
      return true;
    }
    if (url.pathname === "/api/content/audiobook/library") {
      sendJson(res, {
        items: [],
        total: 0,
        limit: Number(url.searchParams.get("limit")),
        offset: 0,
      });
      return true;
    }
    if (url.pathname === "/api/content-review/podcast/queue") {
      sendJson(res, { items: [], due_count: 0, total_count: 0 });
      return true;
    }
    if (
      ["/api/review-workspace/sources", "/api/review-workspace/units"].includes(
        url.pathname,
      )
    ) {
      assert(["reading", "podcast"].includes(url.searchParams.get("category")));
      sendJson(res, {
        items: [],
        total_count: 0,
        entry_count: 0,
        eligible_task_count: 0,
        next_cursor: null,
        version: `empty-${url.searchParams.get("category")}`,
        complete: true,
        initials: {},
      });
      return true;
    }
    if (
      [
        "/api/podcast-review/local/prepare/new",
        "/api/podcast-review/local/prepare/due",
      ].includes(url.pathname)
    ) {
      sendJson(res, {
        protocol_version: 1,
        queue_kind: url.pathname.endsWith("/new") ? "new" : "due",
        prepared_at: new Date().toISOString(),
        session_id: null,
        inventory: {
          new_count: 0,
          due_count: 0,
          pending_sync_count: 0,
          upload_failed_count: 0,
        },
        items: [],
      });
      return true;
    }
  }

  if (
    method === "POST" &&
    url.pathname === "/api/podcast/current-list/context"
  ) {
    state.podcastContextCount += 1;
    sendJson(res, { status: "ok" });
    return true;
  }
  if (
    method === "POST" &&
    ["/api/podcast/session/local-activity", "/api/content/activity"].includes(
      url.pathname,
    )
  ) {
    const body = await readRequestJson(req);
    assert.equal(typeof body.event_id, "string");
    sendJson(res, { status: "ok", event_id: body.event_id });
    return true;
  }
  if (method === "POST" && url.pathname === "/api/performance/snapshots") {
    const body = await readRequestJson(req);
    const end = new Date().toISOString().slice(0, 10);
    const start = (days) =>
      new Date(Date.parse(`${end}T12:00:00Z`) - (days - 1) * 86400000)
        .toISOString()
        .slice(0, 10);
    sendJson(res, {
      snapshot_id: "desktop-full-player-snapshot",
      as_of: new Date().toISOString(),
      timezone: body.timezone,
      units: "seconds-review-milliseconds",
      week_start: "monday",
      content_date_semantics: "recorded-local-date",
      event_date_semantics: "requested-timezone",
      coverage_start: start(365),
      coverage_end: end,
      daily: [],
      feed_rows: 0,
      receipt_rows: 0,
      windows: [30, 84, 365].map((days) => ({
        days,
        start_inclusive: start(days),
        end_inclusive: end,
        feed_start_inclusive: start(days),
        boundary_through: start(days),
        boundary_days: [],
        sentence_review_ms: 0,
        article_review_ms: 0,
        totals: {
          study_time: { total_minutes: 0, total_seconds: 0 },
          reading_stats: { total_words: 0, articles_count: 0 },
        },
      })),
    });
    return true;
  }

  if (method === "POST" && url.pathname === "/api/analytics/events/batch") {
    const batch = await readRequestJson(req);
    state.analyticsBatches.push(batch);
    sendJson(res, {
      accepted: Array.isArray(batch.events) ? batch.events.length : 0,
      deduped: 0,
      rejected: 0,
      errors: [],
    });
    return true;
  }

  if (url.pathname === "/api/logs") {
    if (method !== "POST") return false;
    sendNoContent(res);
    return true;
  }

  if (url.pathname === "/api/auth/me") {
    sendJson(res, {
      id: "desktop-e2e-user",
      email: "desktop-e2e@example.com",
      username: "desktop-e2e",
      avatar_url: null,
      role: "user",
      is_active: true,
      created_at: "2026-07-07T00:00:00.000Z",
    });
    return true;
  }

  if (url.pathname === "/api/settings/preferences") {
    sendJson(res, {
      schema_version: 1,
      revision: 0,
      preferences: {},
      field_updated_at: {},
      updated_at: null,
    });
    return true;
  }

  if (url.pathname === "/api/settings/wordbooks/active-entries") {
    sendJson(res, { words: [] });
    return true;
  }

  if (url.pathname === "/api/vocabulary/unfamiliar-items") {
    sendJson(res, { items: [], total: 0, limit: 500, offset: 0 });
    return true;
  }

  if (url.pathname === "/api/vocabulary/usages") {
    sendJson(res, []);
    return true;
  }

  if (url.pathname === "/api/vocabulary/contexts") {
    sendJson(res, { contexts: [] });
    return true;
  }

  if (url.pathname === "/api/content/continue") {
    sendJson(res, { items: [] });
    return true;
  }

  if (url.pathname === "/api/content/source-summary") {
    sendJson(res, {
      schema_version: "1",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 0, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    });
    return true;
  }

  if (
    url.pathname === "/api/content/catalog/epub" ||
    url.pathname === "/api/content/catalog/comic" ||
    url.pathname === "/api/content/catalog/plain_text"
  ) {
    sendJson(res, { items: [] });
    return true;
  }

  if (url.pathname === "/api/practice/today") {
    sendJson(res, {
      day: { session_count: 0 },
      active_session: null,
    });
    return true;
  }

  if (url.pathname === "/api/learning/highlight-state") {
    sendJson(res, {
      schema_version: 2,
      revision: "v2:desktop-empty",
      generated_at: "2026-09-12T00:00:00.000Z",
      wordbook: { words: [], phrases: [] },
      unfamiliar: { words: [], phrases: [] },
      mastered: { words: [], phrases: [] },
    });
    return true;
  }

  if (url.pathname === "/api/podcast/episodes/batch") {
    sendJson(res, [
      {
        episode: {
          id: Number(podcastEpisodeId),
          guid: "desktop-analytics-fixture",
          title: podcastTitle,
          audio_url: publisherAudioUrl,
          duration_seconds: 180,
          transcript_status: "completed",
        },
        feed: { id: 17, title: "Desktop Analytics Feed" },
      },
    ]);
    return true;
  }

  if (url.pathname === "/api/podcast/transcription-jobs/batch") {
    sendJson(res, {
      jobs: {},
      transcripts: {
        [podcastEpisodeId]: { revision: "legacy", available: true },
      },
    });
    return true;
  }

  if (
    url.pathname === `/api/podcast-review/episodes/${podcastEpisodeId}/evidence`
  ) {
    sendJson(res, []);
    return true;
  }

  if (url.pathname === `/api/podcast/episode/${podcastEpisodeId}/artwork`) {
    res.writeHead(200, { "Content-Type": "image/svg+xml" });
    res.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#888"/></svg>',
    );
    return true;
  }

  if (url.pathname === "/api/podcast/alignment/capability") {
    sendJson(res, {
      available: false,
      window_seconds: 15,
      max_window_seconds: 30,
    });
    return true;
  }

  if (url.pathname === "/api/voice/captions/capability") {
    sendJson(res, { enabled: false, mode: "streaming", max_seconds: 120 });
    return true;
  }

  if (url.pathname === "/api/podcast/feeds") {
    sendJson(res, []);
    return true;
  }

  if (url.pathname === `/api/content/player/podcast/${podcastEpisodeId}`) {
    sendJson(
      res,
      {
        id: `podcast:${podcastEpisodeId}`,
        source_type: "podcast",
        title: podcastTitle,
        audio_url: publisherAudioUrl,
        blocks: podcastSegments,
        metadata: {
          episode_id: Number(podcastEpisodeId),
          transcript_revision: "legacy",
          local_content_revision: contentRevision,
          capabilities: {
            has_audio: true,
            has_text: true,
            has_segments: true,
            has_timeline: true,
            supports_highlight: true,
          },
          feed_id: 17,
          feed_title: "Desktop Analytics Feed",
          duration_seconds: 180,
          position_seconds: 6,
          is_finished: false,
        },
      },
      200,
      {
        "Cache-Control": "private, max-age=0",
        "X-Lumora-Local-Retention": "v1",
        "X-Lumora-Content-Key": `player-core/${encodeURIComponent(`podcast:${podcastEpisodeId}`)}/v1`,
        "X-Lumora-Content-Revision": contentRevision,
        ETag: `"${contentRevision}"`,
      },
    );
    return true;
  }

  if (
    url.pathname === `/api/podcast/episode/${podcastEpisodeId}/playback-token`
  ) {
    sendJson(res, { media_token: "desktop-fixture-media" });
    return true;
  }

  if (url.pathname === `/api/podcast/episode/${podcastEpisodeId}/audio`) {
    res.writeHead(204, {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "no-store",
    });
    res.end();
    return true;
  }

  if (url.pathname === `/api/podcast/episode/${podcastEpisodeId}/position`) {
    sendJson(res, {
      position_seconds: 6,
      progress_percent: 42,
      is_finished: false,
    });
    return true;
  }

  if (url.pathname === `/api/study-basket/podcast/${podcastEpisodeId}`) {
    if (method === "GET") {
      sendJson(res, {
        lookup_items: [],
        bookmarked_sentences: [],
        unclear_marks: studyLogMarks,
      });
      return true;
    }
    sendJson(res, {});
    return true;
  }

  if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
    const body = await readRequestJson(req);
    const sentences = Array.isArray(body.sentences) ? body.sentences : [];
    sendJson(res, {
      results: Object.fromEntries(
        sentences.map((sentence) => [
          sentence,
          sentence === podcastSegments[0].text
            ? [
                {
                  text: "opening sentence",
                  key_word: "sentence",
                  start_word_idx: 6,
                  end_word_idx: 7,
                },
              ]
            : [],
        ]),
      ),
    });
    return true;
  }

  if (url.pathname === "/api/sentence-study/prefetch-collocations") {
    sendJson(res, {});
    return true;
  }

  if (
    url.pathname === `/api/podcast/episode/${podcastEpisodeId}/position/sync`
  ) {
    sendJson(res, { ok: true });
    return true;
  }

  if (url.pathname === "/api/sentence-study/explain-word") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    res.end(
      `data: ${JSON.stringify({
        type: "chunk",
        content: "Short explanation.",
      })}\n\n` + 'data: {"type":"done"}\n\n',
    );
    return true;
  }

  if (url.pathname === "/api/dictionary/sources") {
    sendJson(res, {
      items: [
        {
          source_id: "free_ecdict",
          display_name: "Free ECDICT",
          kind: "free",
          status: "ready",
          capabilities: ["entry"],
          license: { redistributable: true },
        },
      ],
    });
    return true;
  }

  if (url.pathname.startsWith("/api/dictionary/sources/lookup/")) {
    const term = decodeURIComponent(url.pathname.split("/").pop() || "");
    sendJson(res, {
      results: [
        {
          source_id: "free_ecdict",
          found: true,
          entry: {
            word: term,
            definitions: [`Definition for ${term}`],
          },
        },
      ],
    });
    return true;
  }

  if (url.pathname === "/api/vocabulary/log") {
    sendJson(res, { id: 1001 });
    return true;
  }

  if (url.pathname === "/api/speech-synthesis") {
    res.writeHead(200, {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "no-store",
    });
    res.end("");
    return true;
  }

  return false;
}

function startWebMockServer() {
  const state = {
    analyticsBatches: [],
    podcastContextCount: 0,
    unhandledRoutes: [],
  };

  const waitHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Desktop Full Player E2E Wait</title>
  </head>
  <body tabindex="-1">
    <main id="app">desktop-full-player-e2e-ready</main>
  </body>
</html>`;

  const root = resolve(webDistRoot);
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${HOST}`);
      if (url.pathname.startsWith("/api/")) {
        if (await handleApiRoute(req, res, url, state)) return;
        const unhandled = `${req.method} ${url.pathname}`;
        state.unhandledRoutes.push(unhandled);
        throw new Error(
          `Unhandled desktop full-player API route: ${unhandled}`,
        );
      }

      if (url.pathname === "/__desktop_e2e_wait__") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(waitHtml);
        return;
      }

      const filePath = resolveStaticFilePath(root, url.pathname);
      if (!filePath) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }

      res.writeHead(200, {
        "Content-Type":
          mimeTypes.get(extname(filePath).toLowerCase()) ||
          "application/octet-stream",
        "Cache-Control": "no-store",
      });
      res.end(readFileSync(filePath));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String(error?.stack || error));
    }
  });

  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(0, HOST, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Web mock server did not expose a TCP port"));
        return;
      }
      resolveServer({
        server,
        state,
        baseUrl: `http://${HOST}:${address.port}`,
      });
    });
  });
}

function waitForCondition(check, message, timeoutMs = 15_000) {
  const startedAt = Date.now();
  return new Promise((resolveWait, reject) => {
    const poll = () => {
      try {
        if (check()) {
          resolveWait();
          return;
        }
      } catch (error) {
        reject(error);
        return;
      }

      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error(message));
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

function flattenAnalyticsEvents(state) {
  return state.analyticsBatches.flatMap((batch) =>
    Array.isArray(batch.events) ? batch.events : [],
  );
}

async function verifyStudyLogReopen(page) {
  const expand = page.getByTitle("Expand Study Log");
  const collapse = page.getByTitle("Collapse Study Log");
  const drawer = page.locator('[data-study-basket-panel="desktop"]');
  const scroller = drawer.locator('[data-study-basket-scroll="desktop"]');
  const mark = (time) =>
    scroller.locator(
      `[data-study-basket-item-key="unclear:study-log-${time}"]`,
    );
  const settle = () =>
    drawer.evaluate(async (node) => {
      await Promise.all(node.getAnimations().map(({ finished }) => finished));
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
    });
  const reopen = async () => {
    await collapse.click();
    await settle();
    await expand.click();
    await scroller.waitFor();
    await settle();
  };
  const bottomGap = () =>
    scroller.evaluate(
      (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
    );

  await expand.click();
  await mark(0).waitFor({ state: "attached" });
  await settle();
  await scroller.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await settle();
  assert(
    (await bottomGap()) <= 1,
    "fixture must start at the bottom of the Study Log",
  );
  await reopen();
  assert((await bottomGap()) <= 1, "Study Log must reopen at the bottom");

  const middleMark = mark(47);
  await middleMark.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await settle();
  const measureMark = () =>
    middleMark.evaluate((node) => {
      const viewport = node.closest('[data-study-basket-scroll="desktop"]');
      return (
        node.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      );
    });
  const before = await measureMark();
  await reopen();
  const after = await measureMark();
  assert(
    Math.abs(after - before) <= 2,
    `Study Log must reopen on the same visible mark (${before}px before, ${after}px after)`,
  );
  await collapse.click();
}

async function run() {
  assert(existsSync(mainEntry), `Desktop main entry is missing: ${mainEntry}`);
  assert(
    existsSync(join(webDistRoot, "index.html")),
    `Web build is missing. Run pnpm --filter @lumoralingo/web build first: ${webDistRoot}`,
  );

  const { server, state, baseUrl } = await startWebMockServer();
  const waitUrl = `${baseUrl}/__desktop_e2e_wait__`;
  const userDataDir = mkdtempSync(
    join(tmpdir(), "lumoralingo-desktop-podcast-full-player-"),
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
        LUMORALINGO_DESKTOP_WEB_URL: waitUrl,
        LUMORALINGO_DESKTOP_BACKEND_MODE: "off",
        LUMORALINGO_DESKTOP_AUTO_UPDATE: "false",
        LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        LUMORALINGO_DESKTOP_TRAY: "false",
        LUMORALINGO_DESKTOP_CONTEXT_INSPECTOR: "true",
        LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        LUMORALINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        LUMORALINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    await waitForCondition(
      () => electronApp.windows().some((page) => page.url() === waitUrl),
      "the main Electron window should load the fixture wait page",
    );
    const window = electronApp.windows().find((page) => page.url() === waitUrl);
    window.on("pageerror", (error) =>
      console.error("Player runtime error:", error.message),
    );
    window.on("console", (message) => {
      if (message.type() === "error")
        console.error("Player console error:", message.text());
    });
    await window.waitForFunction(
      (targetUrl) =>
        window.location.href === targetUrl &&
        document.querySelector("#app")?.textContent ===
          "desktop-full-player-e2e-ready",
      waitUrl,
      { timeout: 30000 },
    );

    const runtimeInfo = await window.evaluate(async () =>
      window.lumoraDesktop?.getRuntimeInfo
        ? window.lumoraDesktop.getRuntimeInfo()
        : null,
    );
    assert(runtimeInfo, "runtime info should be exposed through preload");
    assert.equal(runtimeInfo.appUrl, waitUrl);
    assert.equal(runtimeInfo.backendMode, "off");

    const configured = await window.evaluate(async () => {
      const shell = window.lumoraDesktop;
      if (!shell?.saveSettingsSnapshot) return false;
      const settings = {
        desktopRuntimeMode: "cloud",
        backendBaseUrl: "",
        backendOverrideEnabled: false,
        cloudSyncEnabled: true,
        localMergeRequired: false,
        unclearMarkAutoReplayCount: 1,
        podcastProxyPlaybackEnabled: true,
      };
      const saved = await shell.saveSettingsSnapshot(settings);
      window.localStorage.setItem("user_settings", JSON.stringify(settings));
      // Structurally valid fixture JWT; the local mock server owns admission.
      const payload = btoa(
        JSON.stringify({
          sub: "desktop-e2e-user",
          email: "desktop-e2e@example.com",
          username: "desktop-e2e",
          exp: 4142444800,
        }),
      );
      window.localStorage.setItem(
        "access_token",
        `eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.${payload}.e2e`,
      );
      window.localStorage.setItem(
        "token_expiry",
        String(Date.now() + 60 * 60 * 1000),
      );
      return saved === true;
    });
    assert.equal(configured, true, "desktop runtime settings should save");

    await window.addInitScript(() => {
      window.__podcastInputKeys = [];
      window.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            window.__podcastInputKeys.push({
              key: event.key,
              at: performance.now(),
            });
          }
        },
        true,
      );
      class FakeAudio extends EventTarget {
        preload = "";
        duration = 180;
        playbackRate = 1;
        paused = true;
        ended = false;
        privateSrc = "";
        privateCurrentTime = 0;
        seeks = [];

        constructor(src) {
          super();
          window.__podcastTestAudios ??= [];
          window.__podcastTestAudios.push(this);
          if (src) this.src = src;
        }

        get src() {
          return this.privateSrc;
        }

        set src(value) {
          this.privateSrc = value;
          this.paused = true;
          this.ended = false;
          window.setTimeout(() => {
            this.dispatchEvent(new Event("loadedmetadata"));
            this.dispatchEvent(new Event("canplay"));
          }, 0);
        }

        get currentTime() {
          return this.privateCurrentTime;
        }

        set currentTime(value) {
          this.privateCurrentTime = Math.max(0, Number(value) || 0);
          this.seeks.push({
            time: this.privateCurrentTime,
            at: performance.now(),
          });
          this.dispatchEvent(new Event("timeupdate"));
        }

        async play() {
          this.paused = false;
          this.dispatchEvent(new Event("play"));
          this.dispatchEvent(new Event("playing"));
        }

        pause() {
          if (this.paused) return;
          this.paused = true;
          this.dispatchEvent(new Event("pause"));
        }

        load() {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        }
      }

      Object.defineProperty(window, "Audio", {
        configurable: true,
        writable: true,
        value: FakeAudio,
      });
    });

    await window.goto(
      `${baseUrl}/player/podcast/${podcastEpisodeId}?autoplay=1&resume=1`,
      { waitUntil: "domcontentloaded", timeout: 30000 },
    );
    await window
      .getByRole("heading", { name: podcastTitle })
      .waitFor({ state: "visible", timeout: 30000 });
    await waitForCondition(
      () => state.podcastContextCount > 0,
      "podcast playback context should be accepted in desktop full-player E2E",
    );

    await window.bringToFront();
    await verifyStudyLogReopen(window);
    process.stdout.write("Desktop Study Log reopen regression passed.\n");
    await window.getByRole("button", { name: "Show transcript" }).click();
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowLeft");
    await window.keyboard.press("ArrowUp");
    const isEpisodeAudioPaused = () =>
      window.evaluate((episodeId) => {
        const episodeAudio = window.__podcastTestAudios?.find((audio) =>
          audio.src.includes(`/api/podcast/episode/${episodeId}/`),
        );
        return episodeAudio?.paused ?? null;
      }, podcastEpisodeId);
    const waitForEpisodeAudioPaused = (paused) =>
      window.waitForFunction(
        ({ episodeId, paused }) => {
          const episodeAudio = window.__podcastTestAudios?.find((audio) =>
            audio.src.includes(`/api/podcast/episode/${episodeId}/`),
          );
          return episodeAudio?.paused === paused;
        },
        { episodeId: podcastEpisodeId, paused },
      );
    if (await isEpisodeAudioPaused()) {
      await window.keyboard.press("Space");
    }
    await waitForEpisodeAudioPaused(false);
    await window.keyboard.press("Space");
    await waitForEpisodeAudioPaused(true);
    await window.keyboard.press("Space");
    await waitForEpisodeAudioPaused(false);

    await window
      .locator('[data-audio-segment-index="0"] span[data-word]')
      .first()
      .waitFor({ state: "visible", timeout: 5000 });
    const activeTranscriptSegment = window.locator(
      '[data-audio-segment-active="true"]',
    );
    const readActiveSubtitleMetrics = () =>
      activeTranscriptSegment.evaluate((segment) => {
        const textContainer =
          segment.querySelector('[data-audio-segment-text="true"]') ?? segment;
        const bounds = textContainer.getBoundingClientRect();
        const style = window.getComputedStyle(textContainer);
        return {
          top: bounds.top,
          width: bounds.width,
          height: bounds.height,
          lineHeight: style.lineHeight,
          wordSpacing: style.wordSpacing,
          paddingTop: style.paddingTop,
          paddingBottom: style.paddingBottom,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
        };
      });
    await window.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime),
          )
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });
    const subtitleMetricsBeforeQuickJump = await readActiveSubtitleMetrics();

    await window.keyboard.press("Control+Enter");
    await window
      .getByText(/Quick Jump/)
      .first()
      .waitFor({
        state: "visible",
        timeout: 5000,
      });
    await waitForEpisodeAudioPaused(true);
    const subtitleMetricsDuringQuickJump = await readActiveSubtitleMetrics();
    assert.deepEqual(
      {
        wordSpacing: subtitleMetricsDuringQuickJump.wordSpacing,
        paddingBottom: subtitleMetricsDuringQuickJump.paddingBottom,
        paddingLeft: subtitleMetricsDuringQuickJump.paddingLeft,
        paddingRight: subtitleMetricsDuringQuickJump.paddingRight,
      },
      {
        wordSpacing: subtitleMetricsBeforeQuickJump.wordSpacing,
        paddingBottom: subtitleMetricsBeforeQuickJump.paddingBottom,
        paddingLeft: subtitleMetricsBeforeQuickJump.paddingLeft,
        paddingRight: subtitleMetricsBeforeQuickJump.paddingRight,
      },
      "Quick Jump must preserve horizontal subtitle text metrics",
    );
    assert(
      Number.parseFloat(subtitleMetricsDuringQuickJump.lineHeight) >
        Number.parseFloat(subtitleMetricsBeforeQuickJump.lineHeight),
      "Quick Jump must add vertical line spacing for badge lanes",
    );
    assert(
      Number.parseFloat(subtitleMetricsDuringQuickJump.paddingTop) >
        Number.parseFloat(subtitleMetricsBeforeQuickJump.paddingTop),
      "Quick Jump must add top clearance for badge lanes",
    );
    assert(
      Math.abs(
        subtitleMetricsDuringQuickJump.width -
          subtitleMetricsBeforeQuickJump.width,
      ) < 1,
      "Quick Jump must not change subtitle width",
    );
    assert(
      subtitleMetricsDuringQuickJump.height >
        subtitleMetricsBeforeQuickJump.height,
      "Quick Jump must expand only the vertical subtitle geometry",
    );
    await window.keyboard.press("Enter");
    const wordInspector = window.locator("[data-word-inspector]");
    await wordInspector.waitFor({ state: "visible", timeout: 5000 });
    await window.keyboard.press("Escape");
    await wordInspector.waitFor({ state: "hidden", timeout: 5000 });
    await waitForEpisodeAudioPaused(false);
    await window.getByRole("button", { name: "Mask transcript" }).click();

    const firstRow = window.locator('[data-audio-segment-index="0"]');
    await firstRow.click();
    // Observe beyond the old 3.2-second reveal expiry, not a loading delay.
    await window.waitForTimeout(3500);
    assert.equal(
      await firstRow.getAttribute("data-audio-segment-visible"),
      "true",
    );
    await window.keyboard.press("ArrowDown");
    await window
      .locator(
        '[data-audio-segment-index="1"][data-audio-segment-active="true"]',
      )
      .waitFor();
    assert.equal(
      await firstRow.getAttribute("data-audio-segment-visible"),
      "true",
    );
    assert.equal(await firstRow.getAttribute("tabindex"), null);
    assert.equal(
      await firstRow.evaluate((row) => getComputedStyle(row).outlineColor),
      "rgba(0, 0, 0, 0)",
      "revealed rows must not retain the browser's orange keyboard-focus outline",
    );

    await firstRow.locator('[data-word="analytics"]').click();
    await wordInspector.waitFor({ state: "visible" });
    await window.keyboard.press("Escape");
    await wordInspector.waitFor({ state: "hidden" });
    await firstRow.locator('[data-collocation="true"]').click();
    await wordInspector.waitFor({ state: "visible" });
    await window.keyboard.press("Escape");
    await wordInspector.waitFor({ state: "hidden" });

    const scroller = window.locator('[data-virtuoso-scroller="true"]');
    const scrollerBounds = await scroller.boundingBox();
    assert(scrollerBounds, "transcript scroll bounds should be available");
    await window.mouse.move(
      scrollerBounds.x + scrollerBounds.width / 2,
      scrollerBounds.y + scrollerBounds.height / 2,
    );
    await window.mouse.wheel(0, 700);
    await window.waitForFunction(
      () =>
        document.querySelector('[data-virtuoso-scroller="true"]')?.scrollTop >
        200,
    );
    const manualScrollTop = await scroller.evaluate((node) => node.scrollTop);
    await window.evaluate((episodeId) => {
      const audio = window.__podcastTestAudios.find((item) =>
        item.src.includes(`/api/podcast/episode/${episodeId}/`),
      );
      audio.currentTime = 9.5;
    }, podcastEpisodeId);
    const progressSlider = window.getByRole("slider", { name: "Seek audio" });
    await window.waitForFunction(
      () =>
        Number(document.querySelector('input[type="range"]')?.value) === 9.5,
    );
    await window.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    assert(
      Math.abs(
        (await scroller.evaluate((node) => node.scrollTop)) - manualScrollTop,
      ) < 2,
      "sentence advancement must not pull a manually scrolled transcript back",
    );
    await window
      .getByRole("button", { name: "Back to playing sentence" })
      .click();
    await window.waitForFunction(() => {
      const scroller = document.querySelector(
        '[data-virtuoso-scroller="true"]',
      );
      const row = scroller?.querySelector('[data-audio-segment-active="true"]');
      if (!row) return false;
      const viewport = scroller.getBoundingClientRect();
      const target = row.getBoundingClientRect();
      // Early/late rows cannot always be centered at a scroll boundary.
      return target.top >= viewport.top && target.bottom <= viewport.bottom;
    });

    const sliderBounds = await progressSlider.boundingBox();
    assert(sliderBounds, "progress slider bounds should be available");
    const sliderY = sliderBounds.y + sliderBounds.height / 2;
    await window.mouse.move(
      sliderBounds.x + 8 + (sliderBounds.width - 16) * (9.5 / 180),
      sliderY,
    );
    await window.mouse.down();
    await window.mouse.move(
      sliderBounds.x + sliderBounds.width * 0.65,
      sliderY,
      { steps: 8 },
    );
    assert(
      Number(await progressSlider.inputValue()) > 100,
      "dragging should preview the new progress",
    );
    assert.equal(
      await window.evaluate(
        (episodeId) =>
          window.__podcastTestAudios.find((audio) =>
            audio.src.includes(`/api/podcast/episode/${episodeId}/`),
          ).currentTime,
        podcastEpisodeId,
      ),
      9.5,
      "dragging should defer the seek until release",
    );
    await window.mouse.up();
    await window.waitForFunction(
      (episodeId) =>
        window.__podcastTestAudios.find((audio) =>
          audio.src.includes(`/api/podcast/episode/${episodeId}/`),
        ).currentTime > 100,
      podcastEpisodeId,
    );
    await progressSlider.click({
      position: { x: sliderBounds.width * 0.25, y: sliderBounds.height / 2 },
    });
    await window.waitForFunction((episodeId) => {
      const time = window.__podcastTestAudios.find((audio) =>
        audio.src.includes(`/api/podcast/episode/${episodeId}/`),
      ).currentTime;
      return time > 40 && time < 50;
    }, podcastEpisodeId);
    await progressSlider.evaluate((input) => input.blur());
    await window.keyboard.press("m");
    await window
      .locator('[data-audio-segment-replay-context="true"]')
      .first()
      .waitFor();
    const replayTime = window
      .locator(
        '[data-audio-segment-replay-context="true"] [data-audio-segment-time]',
      )
      .first();
    assert.equal(await replayTime.getAttribute("aria-hidden"), null);
    assert.equal(
      await replayTime.evaluate((node) => getComputedStyle(node).filter),
      "none",
      "M's final replay must reveal timestamps as well as text",
    );

    await waitForCondition(
      () => {
        const actions = flattenAnalyticsEvents(state)
          .filter((event) => event.event_name === "podcast_intensive_control")
          .map((event) => event.action);
        return [
          "seek_backward",
          "sentence_prev",
          "pause",
          "quick_jump_lookup",
          "mark_unclear",
        ].every((action) => actions.includes(action));
      },
      "desktop full-player analytics events were not flushed",
      16_000,
    );

    const controlEvents = flattenAnalyticsEvents(state).filter(
      (event) => event.event_name === "podcast_intensive_control",
    );
    const seekEvent = controlEvents.find(
      (event) => event.action === "seek_backward",
    );
    const quickJumpEvent = controlEvents.find(
      (event) => event.action === "quick_jump_lookup",
    );

    assert(seekEvent, "seek_backward event should be emitted");
    assert(quickJumpEvent, "quick_jump_lookup event should be emitted");
    assert.equal(seekEvent.module, "podcast");
    assert.equal(seekEvent.source, "desktop");
    assert.equal(seekEvent.source_type, "podcast");
    assert.equal(seekEvent.content_id, podcastEpisodeId);
    const database = new DatabaseSync(
      join(userDataDir, "client-data", "client-data.sqlite"),
      { readOnly: true },
    );
    try {
      const row = database
        .prepare(
          "SELECT payload FROM local_records WHERE collection = ? AND id = ?",
        )
        .get("activity-sessions", seekEvent.session_id);
      assert(
        row,
        "analytics must reference a real locally persisted listening session",
      );
      const session = JSON.parse(row.payload);
      assert.equal(session.episodeId, Number(podcastEpisodeId));
      assert.equal(session.mode, "intensive");
      assert(
        controlEvents.every(
          (event) => event.session_id === seekEvent.session_id,
        ),
      );
    } finally {
      database.close();
    }
    assert.equal(Number.isFinite(seekEvent.position_seconds), true);
    assert.equal(seekEvent.attributes.input_method, "keyboard");
    assert.equal(seekEvent.attributes.key, "ArrowLeft");
    assert.equal(seekEvent.attributes.repeat_count, 2);
    assert.equal(quickJumpEvent.attributes.input_method, "keyboard");
    assert.equal(quickJumpEvent.attributes.key, "Enter");
    assert.equal(
      Object.hasOwn(quickJumpEvent.attributes, "term"),
      false,
      "persistent analytics must not contain the looked-up learning content",
    );

    const inspector = electronApp
      .windows()
      .find((page) => page.url().includes("context-inspector"));
    assert(inspector, "the real Context Inspector must be running");
    await verifyPodcastIntensiveInteractions({
      page: window,
      inspector,
      episodeId: podcastEpisodeId,
      segments: podcastSegments,
      outputDirectory:
        process.env.LL_PODCAST_INTERACTION_OUTPUT ||
        join(workspaceRoot, ".tmp", "podcast-intensive-interactions"),
    });

    assert.deepEqual(
      state.unhandledRoutes,
      [],
      "all fixture API routes must be declared",
    );
    process.stdout.write("Desktop podcast full-player E2E passed.\n");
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
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(userDataDir, { force: true, recursive: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
