import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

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

console.log("Desktop route performance probe tests passed.");
