import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCacheScope } from "../../../packages/shared/src/clientCache/identity.ts";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import {
  backgroundFixtureResponse,
  desktopFixtureNetworkArgs,
  restrictDesktopFixtureNetwork,
} from "../../../scripts/testing/cache-first-paint-fixture.mjs";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";
const episodeId = "9308";
const clipPlanScopeKey = `podcast-episode:${episodeId}`;
const sessionId = 930800;
const clipId = 930801;
const episodeUnit = `episode:${episodeId}`;
const clipIdentity = { learning_language: "en", transcript_revision: "legacy" };
const selection = {
  ...clipIdentity,
  clip_id: clipId,
  basis: `sha256:${"b".repeat(64)}`,
  content_revision: `sha256:${"c".repeat(64)}`,
};
function assetHeaders(bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  return {
    "cache-control": "private, max-age=0",
    "content-length": String(bytes.byteLength),
    "x-noquitlingo-local-retention": "v1",
    "x-noquitlingo-content-key": "podcast-review-audio/930802/v1",
    "x-noquitlingo-content-revision": digest,
    etag: `"${digest}"`,
  };
}
const sourceDurationSeconds = 4.108;
const staleRssDurationSeconds = 2.5;
const resumePositionSeconds = 2.6;
const candidateStartSeconds = 0.5;
const candidateEndSeconds = 3.95;
const podcastTitle = "Podcast Clip Desktop E2E";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const workspaceRoot = resolve(desktopRoot, "..", "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");
const webDistRoot = join(workspaceRoot, "apps", "web", "dist");
const sourceFixturePath = join(
  workspaceRoot,
  "apps",
  "web",
  "e2e",
  "fixtures",
  "podcast-clip-source.webm.base64",
);

const transcriptSegments = Array.from({ length: 4 }, (_, index) => ({
  type: "audio_segment",
  text: `Clip verification sentence ${index + 1}.`,
  sentences: [`Clip verification sentence ${index + 1}.`],
  start_time: index,
  end_time: index + 0.9,
}));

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

function isInsideRoot(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

function resolveStaticFilePath(root, pathname) {
  const decodedPath = decodeURIComponent(pathname);
  const relativePath = decodedPath === "/" ? "./index.html" : `.${decodedPath}`;
  let candidate = resolve(root, relativePath);
  if (!isInsideRoot(root, candidate)) return null;
  if (existsSync(candidate) && statSync(candidate).isDirectory()) {
    candidate = join(candidate, "index.html");
  }
  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  return join(root, "index.html");
}

function startStaticServer(sourceAudioBytes, state) {
  const waitHtml = `<!doctype html><html><head><meta charset="utf-8" />
    <title>Desktop Podcast Clip E2E Wait</title></head>
    <body><main id="app">desktop-podcast-clip-e2e-ready</main></body></html>`;
  const root = resolve(webDistRoot);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${HOST}`);
      if (url.pathname === "/__desktop_podcast_clip_wait__") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(waitHtml);
        return;
      }
      if (url.pathname === "/api/podcast-review/assets/930802") {
        state.assetPlaybackRequests += 1;
        const assetBytes = state.uploadedAsset || sourceAudioBytes;
        res.writeHead(200, {
          "Content-Type": state.uploadedAsset ? "audio/mp4" : "audio/webm",
          ...assetHeaders(assetBytes),
          "Accept-Ranges": "bytes",
        });
        res.end(assetBytes);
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
        reject(new Error("Desktop Clip static server did not expose a port"));
        return;
      }
      resolveServer({
        server,
        baseUrl: `http://${HOST}:${address.port}`,
      });
    });
  });
}

function planResponse(manual, confirmed = false) {
  return {
    id: 93081,
    episode_id: Number(episodeId),
    ...clipIdentity,
    session_key: clipPlanScopeKey,
    batch_number: 1,
    revision: 1,
    status: confirmed ? "confirmed" : "draft",
    coverage: 1,
    coverage_label: "Focused",
    candidate_count: 1,
    selected_count: confirmed ? 1 : 0,
    manual_count: manual ? 1 : 0,
    estimated_minutes: 1,
    algorithm_version: "podcast-clip-plan-v3-semantic-window",
    candidates: [
      {
        candidate_key: "clip-v3:e2e-segment-2",
        start_seconds: candidateStartSeconds,
        end_seconds: candidateEndSeconds,
        transcript: "Clip verification sentence 3.",
        previous_context: "Clip verification sentence 2.",
        next_context: "Clip verification sentence 4.",
        reasons: manual ? ["manual_clip"] : ["replay"],
        score: manual ? 100 : 12,
        is_manual: manual,
      },
    ],
    created_at: "2026-08-29T00:00:00.000Z",
    confirmed_at: confirmed ? "2026-08-29T00:01:00.000Z" : null,
  };
}

function clipResponse(status, hash = null) {
  return {
    id: clipId,
    episode_id: Number(episodeId),
    ...clipIdentity,
    candidate_key: "clip-v3:e2e-segment-2",
    title: "Clip verification sentence 3.",
    source_title: podcastTitle,
    start_seconds: candidateStartSeconds,
    end_seconds: candidateEndSeconds,
    duration_seconds: candidateEndSeconds - candidateStartSeconds,
    transcript: "Clip verification sentence 3.",
    previous_context: "Clip verification sentence 2.",
    next_context: "Clip verification sentence 4.",
    reasons: ["manual_clip"],
    is_manual: true,
    status,
    upload_error: null,
    asset_id: status === "ready_new" ? 930802 : null,
    asset_sha256: hash,
    source_sha256: status === "ready_new" ? "b".repeat(64) : null,
    asset_url:
      status === "ready_new" ? "/api/podcast-review/assets/930802" : null,
  };
}

function json(route, value, status = 200) {
  return route.fulfill({ status, json: value });
}

function installApiRoutes(page, sourceAudioBytes, state) {
  return page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (url.pathname === "/api/auth/me") {
      await json(route, {
        id: "e2e-user",
        email: "e2e@example.com",
        username: "e2e",
        avatar_url: null,
        role: "user",
        is_active: true,
        created_at: "2026-08-29T00:00:00.000Z",
      });
      return;
    }
    if (url.pathname === "/api/settings/preferences") {
      await json(route, {
        revision: 0,
        preferences: {},
        field_updated_at: {},
        updated_at: null,
      });
      return;
    }
    if (url.pathname === "/api/logs") {
      await route.fulfill({ status: 204 });
      return;
    }
    if (url.pathname === "/api/settings/wordbooks/active-entries") {
      await json(route, { words: [] });
      return;
    }
    if (url.pathname === "/api/vocabulary/contexts") {
      await json(route, { contexts: [] });
      return;
    }
    if (url.pathname === "/api/analytics/events/batch") {
      await json(route, { accepted: 1, deduped: 0, rejected: 0, errors: [] });
      return;
    }
    if (url.pathname === "/api/content/continue") {
      await json(route, { items: [] });
      return;
    }
    if (url.pathname === "/api/content/source-summary") {
      await json(route, {
        schema_version: "1",
        collections: {
          reading: { count: 0, previews: [] },
          podcast: { count: 0, previews: [] },
          audiobook: { count: 0, previews: [] },
          "visual-reading": { count: 0, previews: [] },
        },
      });
      return;
    }
    if (
      url.pathname === "/api/content/catalog/epub" ||
      url.pathname === "/api/content/catalog/comic" ||
      url.pathname === "/api/content/catalog/plain_text"
    ) {
      await json(route, { items: [] });
      return;
    }
    if (url.pathname === "/api/practice/today") {
      await json(route, { day: { session_count: 0 }, active_session: null });
      return;
    }
    if (url.pathname === "/api/podcast/episodes/batch") {
      const requestedIds = request.postDataJSON()?.episode_ids || [];
      await json(
        route,
        requestedIds.includes(Number(episodeId))
          ? [
              {
                episode: {
                  id: Number(episodeId),
                  title: podcastTitle,
                  audio_url: `/api/podcast/episode/${episodeId}/audio`,
                  duration_seconds: staleRssDurationSeconds,
                  position_seconds: resumePositionSeconds,
                  progress_percent: 83,
                  is_finished: false,
                  transcript_status: "completed",
                  image_url: null,
                },
                feed: {
                  id: 93,
                  title: "Clip Verification Feed",
                  image_url: null,
                },
              },
            ]
          : [],
      );
      return;
    }
    if (url.pathname === `/api/podcast/episode/${episodeId}/artwork`) {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#888"/></svg>',
      });
      return;
    }
    if (url.pathname === "/api/podcast/transcription-jobs/batch") {
      await json(route, {
        jobs: {},
        transcripts: { [episodeId]: { revision: "legacy", available: true } },
      });
      return;
    }
    if (url.pathname === "/api/review/queue") {
      await json(route, { items: [], count: 0 });
      return;
    }
    if (url.pathname === "/api/reading-review/queue") {
      await json(route, { items: [], due_count: 0, total_count: 0 });
      return;
    }
    if (url.pathname === `/api/content/player/podcast/${episodeId}`) {
      await json(route, {
        id: `podcast:${episodeId}`,
        source_type: "podcast",
        title: podcastTitle,
        audio_url: `/api/podcast/episode/${episodeId}/audio`,
        blocks: transcriptSegments,
        metadata: {
          episode_id: Number(episodeId),
          transcript_revision: "legacy",
          feed_id: 93,
          feed_title: "Clip Verification Feed",
          duration_seconds: staleRssDurationSeconds,
          position_seconds: resumePositionSeconds,
          is_finished: false,
        },
      });
      return;
    }
    if (url.pathname === `/api/podcast/episode/${episodeId}/audio`) {
      state.remoteSourceRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: "audio/webm",
        body: sourceAudioBytes,
      });
      return;
    }
    if (url.pathname === `/api/podcast/episode/${episodeId}/position`) {
      await json(route, {
        position_seconds: resumePositionSeconds,
        progress_percent: 83,
        is_finished: false,
      });
      return;
    }
    if (url.pathname === `/api/study-basket/podcast/${episodeId}`) {
      await json(route, {
        lookup_items: [],
        bookmarked_sentences: [],
        unclear_marks: [],
      });
      return;
    }
    if (
      url.pathname === "/api/sentence-study/detect-collocations-batch" ||
      url.pathname === "/api/sentence-study/prefetch-collocations"
    ) {
      await json(route, url.pathname.endsWith("-batch") ? { results: {} } : {});
      return;
    }
    if (
      method === "POST" &&
      url.pathname === "/api/podcast/current-list/context"
    ) {
      assert.equal(request.postDataJSON().episode_id, Number(episodeId));
      state.contextAccepted = true;
      return json(route, { status: "ok" });
    }
    if (
      method === "POST" &&
      ["/api/podcast/session/local-activity", "/api/content/activity"].includes(
        url.pathname,
      )
    ) {
      const { event_id } = request.postDataJSON();
      assert.equal(typeof event_id, "string");
      return json(route, { status: "ok", event_id });
    }
    if (
      method === "POST" &&
      url.pathname ===
        `/api/podcast/episode/${episodeId}/position/completion-sync`
    ) {
      const body = request.postDataJSON();
      assert.equal(body.sync_kind, "completion");
      assert.equal(body.is_finished, true);
      return json(route, { success: true, is_finished: true });
    }
    if (url.pathname === "/api/podcast/session/start-v2") {
      state.sessionStartCount += 1;
      await json(route, {
        session_id: sessionId,
        session_token: "podcast-clip-desktop-token",
        tracking_version: 2,
        started_at: "2026-08-29T00:00:00.000Z",
      });
      return;
    }
    if (
      url.pathname === "/api/podcast/session/ingest-v2" ||
      url.pathname === "/api/podcast/session/end-v2"
    ) {
      await json(route, {
        accepted: true,
        applied_delta_seconds: 0,
        server_total_active_seconds: 0,
        last_seq: 1,
      });
      return;
    }
    if (url.pathname === `/api/podcast/episode/${episodeId}/position/sync`) {
      await json(route, { ok: true });
      return;
    }
    if (url.pathname === `/api/podcast-review/episodes/${episodeId}/evidence`) {
      if (method === "GET") {
        assert.equal(url.searchParams.get("learning_language"), "en");
        assert.equal(url.searchParams.get("session_key"), clipPlanScopeKey);
        await json(route, []);
      } else {
        assert.equal(method, "PUT");
        const evidence = request.postDataJSON();
        assert.equal(evidence.kind, "manual_clip");
        assert.equal(evidence.learning_language, "en");
        assert.equal(evidence.transcript_revision, "legacy");
        assert.equal(evidence.session_key, clipPlanScopeKey);
        state.manualEvidence = true;
        await json(route, {
          id: 93083,
          episode_id: Number(episodeId),
          ...evidence,
        });
      }
      return;
    }
    if (
      method === "POST" &&
      url.pathname === `/api/podcast-review/episodes/${episodeId}/plans`
    ) {
      const plan = request.postDataJSON();
      assert.equal(plan.learning_language, "en");
      assert.equal(plan.transcript_revision, "legacy");
      state.planRequests.push(plan);
      await json(route, planResponse(state.manualEvidence));
      return;
    }
    if (
      method === "POST" &&
      url.pathname === "/api/podcast-review/plans/93081/confirm"
    ) {
      assert.equal(
        state.manualEvidence,
        true,
        "Confirm only after marking the Clip",
      );
      assert.deepEqual(request.postDataJSON().selected_candidate_keys, [
        "clip-v3:e2e-segment-2",
      ]);
      await json(route, {
        plan: planResponse(true, true),
        clips: [clipResponse("awaiting_upload")],
      });
      return;
    }
    if (url.pathname === `/api/podcast-review/clips/${clipId}/asset`) {
      state.uploadedMultipart = request.postDataBuffer();
      state.uploadContentType = request.headers()["content-type"] || "";
      state.uploadedAsset = extractMultipartAudio(
        state.uploadedMultipart,
        state.uploadContentType,
      );
      state.assetHash = createHash("sha256")
        .update(state.uploadedAsset)
        .digest("hex");
      state.assetReady = true;
      await json(route, {
        clip: clipResponse("ready_new", state.assetHash),
        reused: false,
      });
      return;
    }
    if (url.pathname === "/api/podcast-review/inventory") {
      await json(route, {
        due_count: 0,
        new_count: state.assetReady && !state.answered ? 1 : 0,
        pending_sync_count: 0,
        upload_failed_count: 0,
        next_due_at: null,
        first_due_clip: null,
        first_new_clip:
          state.assetReady && !state.answered
            ? clipResponse("ready_new", state.assetHash)
            : null,
      });
      return;
    }
    if (url.pathname === "/api/review-workspace/entries") {
      assert.equal(url.searchParams.get("unit_id"), episodeUnit);
      const clip = clipResponse("ready_new", state.assetHash);
      const task = {
        learning_language: clipIdentity.learning_language,
        key: `podcast_clip:${clipId}`,
        kind: "podcast_clip",
        item_id: clipId,
        source_id: "podcast:93",
        unit_id: episodeUnit,
        eligible: !state.answered,
        queue_kind: state.answered ? "due" : "new",
        cycle: state.answered ? 93088 : 0,
        due_at: state.nextDueAt,
      };
      await json(route, {
        items: [
          {
            id: task.key,
            kind: "clip",
            task,
            text: clip.transcript,
            context: clip.transcript,
            start_seconds: clip.start_seconds,
            end_seconds: clip.end_seconds,
            clip,
            material_status: "canonical",
          },
        ],
        total_count: 1,
        entry_count: 1,
        eligible_task_count: Number(task.eligible),
        next_cursor: null,
        version: state.answered ? "scheduled" : "ready",
        complete: true,
        contributions: url.searchParams
          .getAll("probe_task_keys")
          .map((key) => ({
            key,
            counted: task.eligible,
            task: task.eligible ? task : null,
          })),
      });
      return;
    }
    if (
      method === "GET" &&
      [
        "/api/podcast-review/local/prepare/new",
        "/api/podcast-review/local/prepare/due",
      ].includes(url.pathname)
    ) {
      const queue = url.pathname.split("/").at(-1);
      const episode = url.searchParams.get("episode_id");
      if (episode !== null) assert.equal(episode, episodeId);
      const ready = state.assetReady && !state.answered;
      await json(route, {
        protocol_version: 1,
        queue_kind: queue,
        episode_id: episode ? Number(episode) : null,
        session_id: null,
        prepared_at: new Date().toISOString(),
        inventory: {
          due_count: 0,
          new_count: Number(ready),
          pending_sync_count: 0,
          upload_failed_count: 0,
          next_due_at: state.nextDueAt,
        },
        items:
          ready && queue === "new"
            ? [
                {
                  ...selection,
                  clip: clipResponse("ready_new", state.assetHash),
                },
              ]
            : [],
      });
      return;
    }
    if (
      url.pathname === "/api/podcast-review/local/evidence" &&
      method === "POST"
    ) {
      const { operation_id, command } = request.postDataJSON();
      const previous = state.receipts.get(operation_id);
      if (previous) {
        await json(route, previous);
        return;
      }
      let result;
      if (command.type === "clip.start") {
        assert.equal(command.episode_id, Number(episodeId));
        assert.deepEqual(command.selection, [selection]);
        state.clipStart = operation_id;
        result = { session_id: 93084 };
      } else {
        assert.equal(command.type, "clip.answer");
        assert.equal(command.session, state.clipStart);
        assert.deepEqual(command.subject, selection);
        assert.equal(command.outcome, "understood");
        state.answered = true;
        state.nextDueAt = new Date(Date.now() + 86_400_000).toISOString();
        result = {
          answer_id: 93086,
          review_item_id: 93087,
          transition_id: 93088,
          rating: "Hard",
          answered_at: new Date().toISOString(),
          next_due_at: state.nextDueAt,
        };
      }
      const receipt = {
        protocol_version: 1,
        operation_id,
        command_type: command.type,
        result,
      };
      state.receipts.set(operation_id, receipt);
      await json(route, receipt);
      return;
    }
    if (url.pathname === "/api/podcast-review/assets/930802") {
      state.assetPlaybackRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: state.uploadedAsset ? "audio/mp4" : "audio/webm",
        headers: assetHeaders(state.uploadedAsset || sourceAudioBytes),
        body: state.uploadedAsset || sourceAudioBytes,
      });
      return;
    }

    const data = await backgroundFixtureResponse(method, url, () =>
      request.postDataJSON(),
    );
    if (data !== undefined && url.pathname === "/api/client-capabilities")
      return route.fulfill({
        headers: { "Cache-Control": "private, no-store" },
        json: data,
      });
    if (data !== undefined) return json(route, data);

    state.unhandledRequests.push(`${method} ${url.pathname}${url.search}`);
    await json(route, { detail: "Unhandled Desktop Clip E2E route" }, 500);
  });
}

function extractMultipartAudio(body, contentType) {
  if (!body) return null;
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) return null;
  const fieldIndex = body.indexOf(Buffer.from('name="audio"'));
  if (fieldIndex < 0) return null;
  const dataStartMarker = Buffer.from("\r\n\r\n");
  const headerEnd = body.indexOf(dataStartMarker, fieldIndex);
  if (headerEnd < 0) return null;
  const dataStart = headerEnd + dataStartMarker.byteLength;
  const dataEnd = body.indexOf(Buffer.from(`\r\n--${boundary}`), dataStart);
  return dataEnd > dataStart
    ? Buffer.from(body.subarray(dataStart, dataEnd))
    : null;
}

function isM4aAudio(body) {
  return (
    body?.indexOf(Buffer.from("ftyp")) === 4 &&
    body.indexOf(Buffer.from("mp4a")) > 0 &&
    body.indexOf(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) < 0
  );
}

async function run() {
  assert(existsSync(mainEntry), `Desktop main entry is missing: ${mainEntry}`);
  assert(
    existsSync(join(webDistRoot, "index.html")),
    `Web build is missing: ${webDistRoot}`,
  );
  assert(
    existsSync(sourceFixturePath),
    `Clip fixture is missing: ${sourceFixturePath}`,
  );

  const sourceAudioBytes = Buffer.from(
    readFileSync(sourceFixturePath, "utf8").replace(/\s+/g, ""),
    "base64",
  );
  const state = {
    answered: false,
    assetReady: false,
    assetPlaybackRequests: 0,
    receipts: new Map(),
    nextDueAt: null,
    contextAccepted: false,
    manualEvidence: false,
    planRequests: [],
    remoteSourceRequests: 0,
    sessionStartCount: 0,
    unhandledRequests: [],
    uploadedAsset: null,
    uploadedMultipart: null,
    uploadContentType: "",
  };
  const { server, baseUrl } = await startStaticServer(sourceAudioBytes, state);
  const waitUrl = `${baseUrl}/__desktop_podcast_clip_wait__`;
  const userDataDir = mkdtempSync(
    join(tmpdir(), "lumoralingo-desktop-podcast-clip-"),
  );
  const accountId = "desktop-clip-e2e";
  const scope = createCacheScope(baseUrl, accountId);
  const scopeDigest = createHash("sha256").update(scope).digest("hex");
  const contentRoot = join(userDataDir, "content");
  const podcastDownloadDir = join(contentRoot, "downloads", "podcasts");
  const localAudioPath = join(
    podcastDownloadDir,
    `${episodeId}_${podcastTitle}.noquitlingo-${scopeDigest}.webm`,
  );
  mkdirSync(podcastDownloadDir, { recursive: true });
  writeFileSync(localAudioPath, sourceAudioBytes);
  // Downloads are account/backend-scoped; an arbitrary legacy filename is not
  // sufficient evidence that this profile owns playable local audio.
  const indexDirectory = join(userDataDir, "noquitlingo");
  mkdirSync(indexDirectory, { recursive: true });
  writeFileSync(
    join(indexDirectory, `desktop_exported_audio_map_v2_${scopeDigest}.json`),
    JSON.stringify({
      version: 2,
      scope,
      records: {
        [episodeId]: {
          path: localAudioPath,
          size: sourceAudioBytes.length,
          mtimeMs: statSync(localAudioPath).mtimeMs,
          updatedAt: new Date().toISOString(),
          sourceTitle: podcastTitle,
          ownsFile: true,
        },
      },
    }),
  );

  const rendererErrors = [];
  let electronApp;
  let runError;

  try {
    electronApp = await electron.launch({
      chromiumSandbox: true,
      args: [
        ...getElectronTestSandboxArgs(),
        ...desktopFixtureNetworkArgs,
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
        LUMORALINGO_DESKTOP_BACKEND_HEALTH_URL: `${baseUrl}/readyz`,
        LUMORALINGO_DESKTOP_DICTIONARY_MODE: "off",
        LUMORALINGO_DESKTOP_AUTO_UPDATE: "false",
        LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        LUMORALINGO_DESKTOP_TRAY: "false",
        LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        LUMORALINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        LUMORALINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    const page = await electronApp.firstWindow();
    await restrictDesktopFixtureNetwork(electronApp, baseUrl);
    page.on("pageerror", (error) => rendererErrors.push(error.message));
    await page.waitForFunction(
      (targetUrl) =>
        window.location.href === targetUrl &&
        document.querySelector("#app")?.textContent ===
          "desktop-podcast-clip-e2e-ready",
      waitUrl,
      { timeout: 30_000 },
    );

    const configured = await page.evaluate(
      async ({ desktopContentDownloadDir, accountId, baseUrl }) => {
        const settings = {
          desktopRuntimeMode: "cloud",
          backendBaseUrl: "",
          backendOverrideEnabled: false,
          cloudSyncEnabled: true,
          localMergeRequired: false,
          desktopContentDownloadDir,
        };
        const saved =
          await window.noQuitLingoDesktop?.saveSettingsSnapshot?.(settings);
        window.localStorage.setItem("user_settings", JSON.stringify(settings));
        window.localStorage.setItem(
          "access_token",
          "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJlMmUtdXNlciIsImVtYWlsIjoiZTJlQGV4YW1wbGUuY29tIiwidXNlcm5hbWUiOiJlMmUiLCJleHAiOjQxNDI0NDQ4MDB9.e2e",
        );
        const tokenExpiry = Date.now() + 60 * 60 * 1000;
        window.localStorage.setItem("token_expiry", String(tokenExpiry));
        const now = new Date().toISOString();
        window.localStorage.setItem(
          "auth_account_registry_v1",
          JSON.stringify({
            version: 1,
            activeAccountId: accountId,
            accounts: [
              {
                id: accountId,
                email: "e2e@example.com",
                backendBaseUrl: baseUrl,
                status: "active",
                createdAt: now,
                lastUsedAt: now,
              },
            ],
            tokensByAccountId: {
              [accountId]: {
                accessToken: window.localStorage.getItem("access_token"),
                tokenExpiry,
              },
            },
            migratedLegacy: true,
          }),
        );
        return saved === true;
      },
      { desktopContentDownloadDir: contentRoot, accountId, baseUrl },
    );
    assert.equal(configured, true, "Desktop settings should save through IPC");

    await page.addInitScript(() => {
      const NativeAudio = window.Audio;
      function TrackedAudio(...args) {
        const audio = new NativeAudio(...args);
        window.__desktopClipNativeAudios ??= [];
        window.__desktopClipNativeAudios.push(audio);
        return audio;
      }
      TrackedAudio.prototype = NativeAudio.prototype;
      Object.setPrototypeOf(TrackedAudio, NativeAudio);
      Object.defineProperty(window, "Audio", {
        configurable: true,
        writable: true,
        value: TrackedAudio,
      });
    });
    await installApiRoutes(page, sourceAudioBytes, state);

    await page.goto(`${baseUrl}/player/podcast/${episodeId}?resume=1`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await page
      .getByRole("heading", { name: podcastTitle })
      .waitFor({ state: "visible", timeout: 30_000 });
    await page.getByText("0:04", { exact: true }).first().waitFor({
      state: "visible",
      timeout: 20_000,
    });
    await page.getByTitle("Expand Study Log").click();
    const planTrigger = page.getByRole("button", { name: "Open Clip Plan" });
    await planTrigger.waitFor({ state: "visible", timeout: 20_000 });
    assert.equal(
      await planTrigger.isEnabled(),
      true,
      "Clip Plan must be available while the downloaded Podcast is paused",
    );
    const [initialPlanResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          response.url() ===
            `${baseUrl}/api/podcast-review/episodes/${episodeId}/plans` &&
          response.ok(),
      ),
      planTrigger.click(),
    ]);
    await page
      .getByRole("heading", { name: "Create review Clips" })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    await page
      .getByText("1 of 1 selected", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    const initialPlan = await initialPlanResponse.json();
    assert.equal(state.manualEvidence, false);
    assert.equal(initialPlan.manual_count, 0);
    assert.deepEqual(
      initialPlan.candidates.map((candidate) => candidate.reasons),
      [["replay"]],
    );

    await page.keyboard.press("Space");

    const clipButton = page.getByRole("button", {
      name: "Clip this moment (C)",
    });
    await clipButton.waitFor({ state: "visible", timeout: 20_000 });
    try {
      await page.waitForFunction(
        () => {
          const button = document.querySelector(
            'button[aria-label="Clip this moment (C)"]',
          );
          // The control can be enabled before playback has a markable position.
          return (
            button instanceof HTMLButtonElement &&
            !button.disabled &&
            window.__desktopClipNativeAudios?.some(
              (audio) =>
                audio.src.startsWith("noquitlingo-media://local-audio/") &&
                !audio.paused &&
                audio.currentTime > 0,
            )
          );
        },
        undefined,
        { timeout: 20_000 },
      );
    } catch (error) {
      const diagnostics = await page.evaluate(async () => ({
        nativeAudioSources: (window.__desktopClipNativeAudios || []).map(
          (audio) => audio.src,
        ),
        userSettings: window.localStorage.getItem("user_settings"),
        settingsSnapshot:
          (await window.noQuitLingoDesktop?.getSettingsSnapshot?.()) || null,
        contentDirectory:
          (await window.noQuitLingoDesktop?.listDirectory?.(
            `${
              JSON.parse(window.localStorage.getItem("user_settings") || "{}")
                .desktopContentDownloadDir
            }/downloads/podcasts`,
          )) || null,
      }));
      throw new Error(
        `Desktop Clip did not become ready during local playback: ${JSON.stringify(
          {
            diagnostics,
            remoteSourceRequests: state.remoteSourceRequests,
            sessionStartCount: state.sessionStartCount,
            unhandledRequests: state.unhandledRequests,
            rendererErrors,
          },
        )}`,
        { cause: error },
      );
    }
    await clipButton.click({ timeout: 20_000 });
    await page.getByText("Clip marked", { exact: true }).waitFor({
      state: "visible",
      timeout: 15_000,
    });

    const nativeAudioSources = await page.evaluate(() =>
      (window.__desktopClipNativeAudios || []).map((audio) => audio.src),
    );
    assert(
      nativeAudioSources.some((src) =>
        src.startsWith("noquitlingo-media://local-audio/"),
      ),
      `Expected native Desktop local media URL, got ${JSON.stringify(nativeAudioSources)}`,
    );
    assert.equal(
      state.remoteSourceRequests,
      0,
      "Desktop Clip must not fetch the remote episode audio when a local download exists",
    );

    if ((await planTrigger.getAttribute("aria-pressed")) !== "true") {
      await planTrigger.click();
    }
    await page
      .getByRole("heading", { name: "Create review Clips" })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    await page.getByRole("button", { name: "Save 1 Clip" }).first().click();
    await page
      .getByRole("region", { name: "Notifications" })
      .getByText("1 Clip ready to review.", { exact: true })
      .waitFor({ state: "visible", timeout: 45_000 });

    assert(
      state.planRequests.every(
        (request) => request.session_key === clipPlanScopeKey,
      ),
      `Expected stable episode Clip scope: ${JSON.stringify(state.planRequests)}`,
    );
    assert(
      state.planRequests.some(
        (request) =>
          Math.abs(
            Number(request.audio_duration_seconds) - sourceDurationSeconds,
          ) < 0.2,
      ),
      `Expected actual local audio duration in plan request: ${JSON.stringify(state.planRequests)}`,
    );
    assert(
      state.uploadedMultipart,
      "Desktop Clip did not upload multipart audio",
    );
    assert(
      state.uploadedMultipart.byteLength > 4_000,
      `Desktop Clip upload was unexpectedly small: ${state.uploadedMultipart.byteLength}`,
    );
    assert.match(state.uploadContentType, /multipart\/form-data/i);
    assert(
      state.uploadedMultipart
        .toString("utf8")
        .includes(`filename="podcast-clip-${clipId}.m4a"`),
      "Desktop Clip upload did not use the canonical .m4a filename",
    );
    assert(state.uploadedAsset, "Desktop Clip multipart audio was not parsed");
    assert(
      state.uploadedAsset.byteLength > 4_000,
      `Desktop Clip audio was unexpectedly small: ${state.uploadedAsset.byteLength}`,
    );
    assert(
      isM4aAudio(state.uploadedAsset),
      "Desktop Clip upload was not M4A/AAC audio",
    );

    assert.equal(state.contextAccepted, true);
    const db = new DatabaseSync(
      join(userDataDir, "client-data", "client-data.sqlite"),
      { readOnly: true },
    );
    try {
      const sessions = db
        .prepare(
          "SELECT payload FROM local_records WHERE collection = 'activity-sessions' AND id LIKE 'local:%'",
        )
        .all()
        .map(({ payload }) => JSON.parse(payload))
        .filter((session) => session.episodeId === Number(episodeId));
      assert.deepEqual(
        sessions.map(({ mode }) => mode),
        ["intensive"],
        "Expected one persisted local intensive Podcast session",
      );
    } finally {
      db.close();
    }

    await page.goto(
      `${baseUrl}/review/podcast-clips?episode=${episodeId}&clip=${clipId}`,
      {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      },
    );
    const review = page.getByRole("main");
    await review
      .getByRole("heading", { name: "Clip verification sentence 3." })
      .waitFor({ state: "visible", timeout: 20_000 });
    await review.locator("audio[src]").waitFor({ state: "attached" });
    await review
      .getByRole("button", { name: "Play Clip", exact: true })
      .click();
    await page.waitForTimeout(750);
    const reviewAudioState = await page.evaluate(() => {
      const audio = document.querySelector("main audio");
      return audio
        ? {
            currentTime: audio.currentTime,
            currentSrc: audio.currentSrc,
            errorCode: audio.error?.code || null,
            networkState: audio.networkState,
            paused: audio.paused,
            readyState: audio.readyState,
            src: audio.src,
          }
        : null;
    });
    assert.equal(
      state.assetPlaybackRequests > 0,
      true,
      `Desktop review did not request the persisted Clip asset: ${JSON.stringify(reviewAudioState)}`,
    );
    assert(
      reviewAudioState &&
        (reviewAudioState.currentTime > 0 || reviewAudioState.paused === false),
      `Desktop review audio did not start: ${JSON.stringify(reviewAudioState)}`,
    );
    await page.getByRole("button", { name: "Reveal transcript" }).click();
    await review
      .getByRole("paragraph")
      .filter({ hasText: "Clip verification sentence 3." })
      .waitFor({ state: "visible", timeout: 10_000 });
    await page.getByRole("button", { name: "Understood" }).click();
    await page
      .getByText("Review complete", { exact: true })
      .waitFor({ state: "visible", timeout: 10_000 });

    assert.equal(
      state.answered,
      true,
      "Desktop review answer was not accepted",
    );
    assert.equal(
      state.sessionStartCount,
      0,
      "Local playback must not open an obsolete server session through /session/start-v2",
    );
    assert.deepEqual(state.unhandledRequests, []);
    assert.deepEqual(rendererErrors, []);

    console.log(
      JSON.stringify(
        {
          result: "passed",
          localMediaProtocol: true,
          remoteSourceRequests: state.remoteSourceRequests,
          actualDurationSeconds: Number(
            state.planRequests.at(-1)?.audio_duration_seconds,
          ),
          uploadedBytes: state.uploadedAsset.byteLength,
          uploadFormat: "M4A/AAC-LC mono 32 kHz",
          reviewCompleted: state.answered,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    if (electronApp) {
      try {
        await electronApp.close();
      } catch (error) {
        if (!runError) throw error;
      }
    }
    await new Promise((resolveClose) => server.close(resolveClose));
    try {
      rmSync(userDataDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch (error) {
      console.warn(
        `Desktop Clip E2E could not remove its temporary profile: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

await run();
