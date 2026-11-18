import assert from "node:assert/strict";

import {
  currentActivityFixture,
  fixtureUnhandledFindings,
  resolveCurrentActivityFixtureResponse,
} from "./current-activity-fixtures.mjs";
import { createFixtureActivityScenario } from "./journey-helpers.mjs";

const response = (path, options = {}) =>
  resolveCurrentActivityFixtureResponse({
    method: options.method ?? "GET",
    url: `http://127.0.0.1:8000${path}`,
    body: options.body,
    state: options.state,
  });

assert.deepEqual(response("/api/auth/me")?.body, currentActivityFixture.user);
assert.equal(response("/api/auth/me")?.body.avatar_url, null);

const readingQuery = `source_id=${encodeURIComponent(currentActivityFixture.reading.sourceId)}`;
const core = response(
  `/api/content/reading/core?${readingQuery}&include_sentences=false`,
);
assert.equal(
  core?.body.requested_source_id,
  currentActivityFixture.reading.sourceId,
);
assert.match(core?.body.core_revision ?? "", /^[a-f0-9]{64}$/);
assert.equal(core?.body.metadata.artifact_key, core?.body.core_revision);
assert.equal(core?.body.metadata.document_revision, core?.body.core_revision);
assert.equal(core?.headers["X-Lumora-Local-Retention"], "v1");
assert.equal(
  core?.headers["X-Lumora-Content-Key"],
  `chapter-core/${encodeURIComponent(currentActivityFixture.reading.sourceId)}/core`,
);
assert.equal(Object.hasOwn(core.body, "study_highlights"), false);
assert.equal(Object.hasOwn(core.body, "sentences"), false);
const studyCore = response(
  `/api/content/reading/core?${readingQuery}&include_sentences=true`,
);
assert.deepEqual(
  studyCore?.body.sentences,
  currentActivityFixture.reading.sentences.map((text, index) => ({
    index,
    text,
  })),
);
assert.match(
  studyCore?.headers["X-Lumora-Content-Key"] ?? "",
  /\/core-sentences$/,
);
const state = response(`/api/content/reading/state?${readingQuery}`);
assert.equal(state?.headers["Cache-Control"], "no-store");
assert.equal(state?.body.core_revision, core.body.core_revision);
assert.equal(
  state?.body.reader_bootstrap.revisions.core,
  core.body.core_revision,
);
assert.deepEqual(state?.body.study_highlights, []);
assert.equal(Object.hasOwn(state.body, "blocks"), false);
assert.equal(response("/api/content/reading/core?source_id=unknown"), null);
assert.equal(
  response(`/api/content/reading/core?${readingQuery}`, { method: "POST" }),
  null,
);

const resolved = response(
  `/api/content/progress/resolve?${readingQuery}&anchor_kind=sentence&anchor_index=1`,
);
assert.deepEqual(resolved?.body.anchor, { kind: "sentence", index: 1 });
assert.deepEqual(resolved?.body.progress.anchor, {
  kind: "sentence",
  index: 0,
});
assert.equal(resolved?.body.total, 3);
assert.equal(resolved?.body.document_revision, core.body.core_revision);
assert.equal(
  response(
    `/api/content/progress/resolve?${readingQuery}&anchor_kind=sentence&anchor_index=3`,
  ),
  null,
);

const replayState = {};
const replay = {
  source_type: "epub",
  source_id: currentActivityFixture.reading.sourceId,
  document_revision: core.body.core_revision,
  content_version: core.body.core_revision,
  progress_version: resolved.body.progress_version,
  anchor: { kind: "sentence", index: 2 },
  is_completed: true,
};
const replayed = response("/api/content/progress/replay", {
  method: "POST",
  body: replay,
  state: replayState,
});
assert.deepEqual(replayed?.body.anchor, { kind: "sentence", index: 2 });
assert.equal(replayed?.body.is_completed, true);
const afterReplay = response(
  `/api/content/progress/resolve?${readingQuery}&anchor_kind=sentence&anchor_index=1`,
  { state: replayState },
);
assert.deepEqual(afterReplay?.body.progress, replayed.body);
assert.equal(
  afterReplay?.body.progress_version,
  replayed.body.progress_version,
);
assert.deepEqual(
  response("/api/content/progress/replay", {
    method: "POST",
    body: replay,
    state: replayState,
  })?.body,
  replayed.body,
);
assert.equal(
  response("/api/content/progress/replay", {
    method: "POST",
    body: { ...replay, anchor: { kind: "sentence", index: 1 } },
    state: replayState,
  })?.status,
  409,
);

const lookupEvidence = {
  protocol_version: 1,
  operation_id: "d7247a43-4084-40b2-94ee-8896f4985e37",
  domain: "study",
  target: currentActivityFixture.reading.sourceId,
  content_revision: core.body.core_revision,
  basis: `sha256:${"b".repeat(64)}`,
  command: {
    type: "reading.lookup",
    value: {
      word: "subtle",
      source_type: "epub",
      source_id: currentActivityFixture.reading.sourceId,
      context_sentence: currentActivityFixture.reading.sentences[0],
      sentence_index: 0,
    },
  },
};
const lookupReceipt = response("/api/learning/local/evidence", {
  method: "POST",
  body: lookupEvidence,
});
assert.equal(lookupReceipt?.body.operation_id, lookupEvidence.operation_id);
assert.equal(lookupReceipt?.body.command_type, "reading.lookup");
assert.match(lookupReceipt?.body.basis ?? "", /^sha256:[a-f0-9]{64}$/);
assert.deepEqual(
  response("/api/learning/local/evidence", {
    method: "POST",
    body: lookupEvidence,
  }),
  lookupReceipt,
);
assert.equal(
  response("/api/learning/local/evidence", {
    method: "POST",
    body: { ...lookupEvidence, command: { type: "not-declared" } },
  }),
  null,
);
assert.equal(response("/api/voice/captions/capability")?.body.enabled, false);

for (const [domain, target] of [
  ["study", currentActivityFixture.reading.sourceId],
  ["podcast", "7301"],
]) {
  const prepared = response(
    `/api/learning/local/prepare/${domain}/${encodeURIComponent(target)}`,
  )?.body;
  assert.equal(prepared?.protocol_version, 1);
  assert.equal(prepared?.domain, domain);
  assert.equal(prepared?.target, target);
  assert.match(prepared?.basis ?? "", /^sha256:[a-f0-9]{64}$/);
  assert.equal(prepared?.content_revision, core.body.core_revision);
  if (domain === "study") assert.equal(prepared?.data.sentence_total, 3);
  else assert.equal(String(prepared?.data.item.id), target);
}
assert.equal(response("/api/learning/local/prepare/study/unknown"), null);
for (const path of [
  "/api/content/uploads/sessions?active=true&limit=20",
  "/api/content/notes/sync?limit=100",
  "/api/content/audiobook/library?limit=50&offset=0",
  "/api/podcast-review/local/prepare/new",
  "/api/podcast-review/local/prepare/due",
]) {
  assert.deepEqual(response(path)?.body.items, []);
  assert.equal(response(path, { method: "DELETE" }), null);
}
assert.deepEqual(
  response("/api/performance/snapshots", {
    method: "POST",
    body: { timezone: "UTC" },
  })?.body.windows.map((window) => window.days),
  [30, 84, 365],
);
assert.equal(response("/api/performance/snapshots"), null);

const collocationSentence = currentActivityFixture.reading.sentences[1];
const detected = response("/api/sentence-study/detect-collocations-batch", {
  method: "POST",
  body: {
    sentences: [
      collocationSentence,
      currentActivityFixture.reading.sentences[0],
    ],
  },
})?.body.results;
assert.equal(detected?.[collocationSentence]?.[0]?.text, "useful context");
assert.equal(detected?.[collocationSentence]?.[0]?.difficulty, 2);
assert.deepEqual(detected?.[currentActivityFixture.reading.sentences[0]], []);

assert.equal(
  response(
    `/api/content/bundle?source_id=${encodeURIComponent(
      currentActivityFixture.reading.sourceId,
    )}`,
  )?.body?.id,
  currentActivityFixture.reading.sourceId,
);
assert.equal(
  response("/api/review/create", {
    method: "POST",
    body: {
      source_id: currentActivityFixture.reading.sourceId,
      sentence_index: 0,
      sentence_text: currentActivityFixture.reading.sentences[0],
      highlighted_items: ["subtle"],
      enrollment_reason: "lookup",
    },
  })?.body?.id,
  "87c5cae6-54f4-4231-9165-6bcde1e47d92",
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

// Ordinary journeys remain diagnostic; strict verification must reject unknown APIs.
for (const strictFixtures of [false, true]) {
  let handleRoute;
  const findings = [];
  const scenario = createFixtureActivityScenario({
    strictFixtures,
    async run() {
      await handleRoute({
        request: () => ({
          method: () => "GET",
          url: () => "http://fixture.invalid/api/not-declared",
          postDataJSON: () => null,
        }),
        fulfill: async (reply) => assert.equal(reply.status, 501),
      });
    },
  });
  await scenario.bootstrap({
    page: {
      addInitScript: async () => {},
      evaluate: async () => {},
      route: async (_pattern, handler) => {
        handleRoute = handler;
      },
    },
  });
  const run = scenario.run({ addFinding: (finding) => findings.push(finding) });
  if (strictFixtures)
    await assert.rejects(
      run,
      /Unhandled deterministic fixture API requests: 1/,
    );
  else await run;
  assert.equal(findings[0]?.code, "fixture_api_unhandled");
}

process.stdout.write("Current Activity journey fixture tests passed.\n");
