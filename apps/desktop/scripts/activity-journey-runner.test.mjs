import assert from "node:assert/strict";

import {
  analyzeActivityCapture,
  createSafeElectronEnvironment,
  evaluateActivityExpectation,
  redactActivityArtifact,
  safeArtifactName,
} from "./activity-journey-runner-lib.mjs";

function activity(sourceId, domain, activityName) {
  return {
    domain,
    activity: activityName,
    title: activityName,
    source: {
      producerId: "desktop-renderer",
      producerInstanceId: "renderer-1",
      sourceId,
      platform: "desktop",
      role: "primary",
      attention: "focused",
    },
    state: { type: domain },
    updatedAt: "2026-08-26T00:00:00.000Z",
  };
}

function source(ownerId, domain, activityName, role = "primary") {
  return {
    ownerId,
    role,
    attention: role === "primary" ? "focused" : "visible",
    producerId: "desktop-renderer",
    producerInstanceId: "renderer-1",
    contribution: {
      id: ownerId,
      platform: "desktop",
      domain,
      activity: activityName,
      priority: 50,
      state: { type: domain },
    },
  };
}

function state({
  primary = activity("web:review-hub", "review", "choosing_review"),
  companions = [],
  sources = [source("web:review-hub", "review", "choosing_review")],
  recentFacts = [],
  recent = [],
  narration = null,
} = {}) {
  return {
    context: {
      ongoing: { primary, companions },
      recent,
      freshness: { stale: false, staleSourceIds: [] },
    },
    sources,
    recentFacts,
    narration,
    diagnostics: { rejectedFrameCount: 0 },
    coverageGap: { active: false, routePathname: "/review" },
  };
}

const before = state();
const firstFact = {
  id: "review:session-1:1:review.session_started.v1",
  type: "review.session_started.v1",
  domain: "review",
};
const secondFact = {
  id: "review:session-2:1:review.session_started.v1",
  type: "review.session_started.v1",
  domain: "review",
};
const podcastPrimary = activity(
  "web:podcast-review",
  "review",
  "reviewing_podcast",
);
const update = state({
  primary: podcastPrimary,
  sources: [source("web:podcast-review", "review", "reviewing_podcast")],
  recentFacts: [firstFact],
  recent: [
    {
      id: "action:session-1",
      kind: "action",
      type: "review.session_started.v1",
      domain: "review",
    },
  ],
  narration: {
    kind: "ongoing_activity",
    message: { id: "activity:ongoing.review.active" },
    sourceRefs: ["desktop-renderer", "web:podcast-review"],
  },
});
const after = state({
  primary: podcastPrimary,
  sources: [source("web:podcast-review", "review", "reviewing_podcast")],
  recentFacts: [firstFact, secondFact],
  recent: [
    {
      id: "action:session-1",
      kind: "action",
      type: "review.session_started.v1",
      domain: "review",
    },
    {
      id: "action:session-2",
      kind: "action",
      type: "review.session_started.v1",
      domain: "review",
    },
  ],
  narration: {
    kind: "ongoing_activity",
    message: { id: "activity:ongoing.review.choosing" },
    sourceRefs: ["desktop-renderer", "web:review-hub"],
  },
});

const analysis = analyzeActivityCapture(before, [update], after);
assert.equal(analysis.classification, "confirmed_activity");
assert.equal(analysis.contextCaptured, true);
assert.equal(analysis.updateCount, 1);
assert.equal(analysis.observedFacts.length, 2);
assert.deepEqual(analysis.duplicateFactTypes, [
  { type: "review.session_started.v1", count: 2 },
]);
assert.equal(analysis.primaryTransitions.length, 2);
assert.equal(analysis.narrationTransitions.length, 3);

const findings = evaluateActivityExpectation(
  {
    capture: "required",
    primary: {
      sourceId: "web:podcast-review",
      domain: "review",
      activity: "reviewing_podcast",
    },
    factTypes: ["review.session_started.v1"],
    recentItemTypes: ["review.session_started.v1"],
    maxFactTypeCounts: { "review.session_started.v1": 1 },
    narrationSourceId: "web:podcast-review",
    excludedCompanionSourceIds: ["web:product-journey"],
    coverageGapActive: false,
  },
  after,
  analysis,
);
assert.deepEqual(
  findings.map((finding) => finding.code),
  ["fact_type_count_exceeded", "narration_source_mismatch"],
);

const forbiddenFindings = evaluateActivityExpectation(
  {
    forbiddenFactTypes: ["review.session_started.v1"],
    forbiddenRecentItemTypes: ["review.session_started.v1"],
  },
  after,
  analysis,
);
assert.deepEqual(
  forbiddenFindings.map((finding) => finding.code),
  ["forbidden_fact_type_observed", "forbidden_recent_type_observed"],
);

const transientFactAnalysis = analyzeActivityCapture(
  before,
  [state({ recentFacts: [firstFact] })],
  before,
);
assert.equal(transientFactAnalysis.contextCaptured, true);
assert.deepEqual(
  transientFactAnalysis.observedFacts.map((fact) => fact.id),
  [firstFact.id],
  "Facts seen only in subscription updates must remain visible to the audit",
);

const coverageOnlyAnalysis = analyzeActivityCapture(
  before,
  [],
  {
    ...before,
    coverageGap: { active: true, routePathname: "/unknown" },
  },
  { droppedUpdateCount: 2, totalObservedUpdateCount: 502 },
);
assert.equal(coverageOnlyAnalysis.classification, "diagnostic_only");
assert.equal(coverageOnlyAnalysis.droppedUpdateCount, 2);
assert.equal(coverageOnlyAnalysis.totalObservedUpdateCount, 502);
assert.equal(
  coverageOnlyAnalysis.contextCaptured,
  false,
  "A coverage diagnostic must not be reported as captured domain context",
);

const redacted = redactActivityArtifact(
  {
    email: "local@example.com",
    password: "top-secret",
    nested: {
      accessToken: "token-value",
      sentence: "Bearer abc.def.ghi at local@example.com",
    },
  },
  { secrets: ["local@example.com", "top-secret"] },
);
assert.deepEqual(redacted, {
  email: "<redacted>",
  password: "<redacted>",
  nested: {
    accessToken: "<redacted>",
    sentence: "Bearer <redacted> at <redacted>",
  },
});
assert.equal(
  safeArtifactName("  Open Review / Podcast!  "),
  "open-review-podcast",
);

const previousEmail = process.env.LL_ACTIVITY_EMAIL;
const previousPassword = process.env.LL_ACTIVITY_PASSWORD;
process.env.LL_ACTIVITY_EMAIL = "child-email@example.com";
process.env.LL_ACTIVITY_PASSWORD = "child-password";
try {
  const childEnvironment = createSafeElectronEnvironment(
    { LL_ACTIVITY_SAFE_FLAG: "true" },
    ["child-email@example.com", "child-password"],
  );
  assert.equal(childEnvironment.LL_ACTIVITY_EMAIL, undefined);
  assert.equal(childEnvironment.LL_ACTIVITY_PASSWORD, undefined);
  assert.equal(childEnvironment.LL_ACTIVITY_SAFE_FLAG, "true");
  assert.throws(
    () =>
      createSafeElectronEnvironment({ FEATURE_PASSWORD: "child-password" }, [
        "child-password",
      ]),
    /must not contain credentials/,
  );
} finally {
  if (previousEmail === undefined) delete process.env.LL_ACTIVITY_EMAIL;
  else process.env.LL_ACTIVITY_EMAIL = previousEmail;
  if (previousPassword === undefined) delete process.env.LL_ACTIVITY_PASSWORD;
  else process.env.LL_ACTIVITY_PASSWORD = previousPassword;
}

process.stdout.write("Desktop Activity Journey Runner tests passed.\n");
