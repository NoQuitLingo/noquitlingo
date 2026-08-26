import assert from "node:assert/strict";

import {
  currentActivityFixture,
  fixtureUnhandledFindings,
  resolveCurrentActivityFixtureResponse,
} from "./current-activity-fixtures.mjs";

const response = (path, options = {}) =>
  resolveCurrentActivityFixtureResponse({
    method: options.method ?? "GET",
    url: `http://127.0.0.1:8000${path}`,
    body: options.body,
  });

assert.deepEqual(response("/api/auth/me")?.body, currentActivityFixture.user);
assert.equal(
  response(
    `/api/content/bundle?source_id=${encodeURIComponent(
      currentActivityFixture.reading.sourceId,
    )}`,
  )?.body?.id,
  currentActivityFixture.reading.sourceId,
);
assert.equal(
  response("/api/review/complete", {
    method: "POST",
    body: { item_id: 17, action: "easy" },
  })?.body?.rating,
  "Easy",
);
assert.equal(
  response("/api/sentence-study/simplify", { method: "POST" })?.kind,
  "sse",
);
const followUpResponse = response("/api/contextual-lookup/follow-up", {
  method: "POST",
});
assert.equal(followUpResponse?.kind, "sse");
assert.match(followUpResponse?.body ?? "", /bounded contextual follow-up/);
assert.doesNotMatch(followUpResponse?.body ?? "", /image_check/);
assert.deepEqual(response("/api/vocabulary/usages")?.body, []);
assert.equal(
  response(
    `/api/content/ocr?source_id=${encodeURIComponent(
      currentActivityFixture.comic.sourceId,
    )}&target_kind=page&target_id=0`,
  )?.body?.result?.regions?.[0]?.text,
  "Context clues matter",
);
assert.equal(
  response("/api/voice-practice/interact", {
    method: "POST",
    body: { user_intention: "huh" },
  })?.body?.next_step,
  "explain_en",
);
assert.equal(response("/api/not-declared"), null);

assert.deepEqual(
  fixtureUnhandledFindings({
    unhandled: [{ method: "POST", pathname: "/api/not-declared" }],
  }),
  [
    {
      code: "fixture_api_unhandled",
      detail: "Deterministic fixture did not handle POST /api/not-declared.",
      actual: { method: "POST", pathname: "/api/not-declared" },
      expected: "a declared deterministic API response",
    },
  ],
);

process.stdout.write("Current Activity journey fixture tests passed.\n");
