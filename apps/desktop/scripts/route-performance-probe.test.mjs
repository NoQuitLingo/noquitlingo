import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCacheScope } from "../../../packages/shared/src/clientCache/identity.ts";

import {
  createRequestTimeline,
  runDesktopRoutePerformanceProbe,
  sanitizeDiagnosticText,
  sanitizeDiagnosticUrl,
  summarizeDurations,
} from "./route-performance-probe-lib.mjs";

class FakePage extends EventEmitter {}

function fakeRequest(url, method = "GET", resourceType = "fetch") {
  return {
    url: () => url,
    method: () => method,
    resourceType: () => resourceType,
    failure: () => ({ errorText: "connection closed" }),
  };
}

const sanitized = sanitizeDiagnosticUrl(
  "https://user:password@example.test/resource?token=secret-token&email=user%40example.test&safe=1",
);
assert(!sanitized.includes("password"));
assert(!sanitized.includes("secret-token"));
assert(!sanitized.includes("user%40example.test"));
assert(sanitized.includes("safe=1"));

const sanitizedText = sanitizeDiagnosticText(
  "https://user:password@example.test/path?email=user@example.test&password=secret Authorization: Bearer token.value eyJheader.payload.signature",
);
assert(!sanitizedText.includes("user:password"));
assert(!sanitizedText.includes("user@example.test"));
assert(!sanitizedText.includes("secret"));
assert(!sanitizedText.includes("token.value"));
assert(!sanitizedText.includes("eyJheader.payload.signature"));

assert.deepEqual(summarizeDurations([400, 100, 300, 200]), {
  count: 4,
  minMs: 100,
  p50Ms: 200,
  p95Ms: 400,
  maxMs: 400,
  averageMs: 250,
});

const invalidMeasurement = {
  name: "invalid",
  start() {},
  waitUntil() {},
};
await assert.rejects(
  runDesktopRoutePerformanceProbe({
    name: "invalid-runs",
    appUrl: "http://127.0.0.1:5173",
    measurements: [{ ...invalidMeasurement, runs: 0 }],
  }),
  /runs must be a positive integer/,
);
await assert.rejects(
  runDesktopRoutePerformanceProbe({
    name: "invalid-budget",
    appUrl: "http://127.0.0.1:5173",
    measurements: [{ ...invalidMeasurement, budgetMs: Number.NaN }],
  }),
  /budgetMs must be a non-negative number/,
);

const page = new FakePage();
let currentTime = 100;
const timeline = createRequestTimeline(page, { now: () => currentTime });
const preexistingRequest = fakeRequest(
  "https://api.example.test/api/podcast/feed/1/artwork?token=secret",
  "GET",
  "image",
);
page.emit("request", preexistingRequest);

currentTime = 150;
const run = timeline.beginRun();
currentTime = 160;
const measuredRequest = fakeRequest(
  "https://api.example.test/api/podcast/episodes/batch",
  "POST",
);
page.emit("request", measuredRequest);

currentTime = 300;
page.emit("response", {
  request: () => preexistingRequest,
  status: () => 200,
  finished: async () => null,
});
await new Promise((resolve) => setImmediate(resolve));

currentTime = 310;
page.emit("requestfailed", measuredRequest);
currentTime = 320;
const rows = timeline.endRun(run);
timeline.dispose();

assert.equal(rows.length, 2);
assert.deepEqual(rows[0], {
  url: "https://api.example.test/api/podcast/feed/1/artwork?token=%3Credacted%3E",
  method: "GET",
  resourceType: "image",
  status: 200,
  failure: null,
  preexisting: true,
  pending: false,
  startOffsetMs: -50,
  durationMs: 200,
  observedMs: 150,
});
assert.deepEqual(rows[1], {
  url: "https://api.example.test/api/podcast/episodes/batch",
  method: "POST",
  resourceType: "fetch",
  status: null,
  failure: "connection closed",
  preexisting: false,
  pending: false,
  startOffsetMs: 10,
  durationMs: 150,
  observedMs: 150,
});

// The Downloads probe must seed the same full-scope v2 envelope as the app,
// not a retired bare map that silently renders an empty Downloads page.
const fixtureDir = mkdtempSync(join(tmpdir(), "podcast-probe-index-"));
const fixturePath = join(fixtureDir, "audio-index.json");
const previousEnv = { ...process.env };
try {
  Object.assign(process.env, {
    LL_PERF_BACKEND_URL: "https://backend.example.test",
    LL_PERF_CONTENT_ROOT: "D:/content",
    LL_PERF_PODCAST_AUDIO_MAP: fixturePath,
    LL_PERF_EXPECTED_DOWNLOADS: "1",
    LL_PERF_ACCOUNT_ID: "fixture-profile-42",
    LL_PERF_EMAIL: "fixture@example.test",
    LL_PERF_PASSWORD: "fixture-only",
  });
  const { default: scenario } =
    await import("./podcast-downloads.performance.mjs");
  const scope = createCacheScope(
    "https://backend.example.test",
    scenario.authentication.accountId,
  );
  const index = {
    version: 2,
    scope,
    records: { 42: { path: "D:/content/downloads/podcasts/42_Episode.mp3" } },
  };
  let written = null;
  const context = {
    session: { scope },
    writeAppDataJson: async (path, value) => {
      written = { path, value };
    },
  };
  writeFileSync(fixturePath, JSON.stringify(index));
  await scenario.prepare(context);
  assert.deepEqual(written, {
    path: `lumoralingo/desktop_exported_audio_map_v2_${createHash("sha256").update(scope).digest("hex")}.json`,
    value: index,
  });
  written = null;
  await assert.rejects(
    scenario.prepare({
      ...context,
      session: {
        scope: createCacheScope("https://backend.example.test", "43"),
      },
    }),
    /different account or backend/,
  );
  assert.equal(written, null);
  writeFileSync(fixturePath, JSON.stringify(index.records));
  await assert.rejects(scenario.prepare(context), /current v2/);
  index.records[42].path = "D:/content-other/42_Episode.mp3";
  writeFileSync(fixturePath, JSON.stringify(index));
  await assert.rejects(
    scenario.prepare(context),
    /outside LL_PERF_CONTENT_ROOT/,
  );
} finally {
  for (const key of Object.keys(process.env)) {
    if (!(key in previousEnv)) delete process.env[key];
  }
  Object.assign(process.env, previousEnv);
  rmSync(fixtureDir, { recursive: true, force: true });
}

console.log("Desktop route performance probe tests passed.");
