import assert from "node:assert/strict";

import { diffActivityStates } from "./context-contract-harness.mjs";

function primaryActivity(overrides = {}) {
  return {
    domain: "reading",
    activity: "reading",
    source: {
      producerId: "desktop-renderer",
      producerInstanceId: "renderer-1",
      sourceId: "web:reading-mode",
      platform: "desktop",
      role: "primary",
      attention: "focused",
    },
    resource: { type: "article", id: "article-1" },
    state: {
      type: "reading",
      currentSentence: { index: 0, text: "A" },
      sentences: [],
    },
    updatedAt: "2026-08-24T00:00:00.000Z",
    ...overrides,
  };
}

function source(overrides = {}) {
  return {
    ownerId: "web:reading-mode",
    role: "primary",
    attention: "focused",
    updatedAt: "2026-08-24T00:00:00.000Z",
    receivedAt: "2026-08-24T00:00:00.000Z",
    producerId: "desktop-renderer",
    producerInstanceId: "renderer-1",
    contribution: {
      id: "web:reading-mode",
      platform: "desktop",
      domain: "reading",
      activity: "reading",
      priority: 50,
      updatedAt: "2026-08-24T00:00:00.000Z",
      resource: { type: "article", id: "article-1" },
      state: {
        type: "reading",
        currentSentence: { index: 0, text: "A" },
        sentences: [],
      },
    },
    ...overrides,
  };
}

function state(overrides = {}) {
  const primary = primaryActivity();
  return {
    context: {
      ongoing: { primary, companions: [] },
      recent: [],
      freshness: { stale: false, staleSourceIds: [] },
    },
    sources: [source()],
    recentFacts: [],
    coverageGap: { active: false },
    ...overrides,
  };
}

const before = state();
const onlyVolatileFieldsChanged = state({
  context: {
    ...before.context,
    ongoing: {
      ...before.context.ongoing,
      primary: {
        ...before.context.ongoing.primary,
        updatedAt: "2026-08-24T00:00:05.000Z",
      },
    },
  },
  sources: [
    {
      ...before.sources[0],
      receivedAt: "2026-08-24T00:00:05.000Z",
      updatedAt: "2026-08-24T00:00:05.000Z",
      contribution: {
        ...before.sources[0].contribution,
        updatedAt: "2026-08-24T00:00:05.000Z",
      },
    },
  ],
});
assert.equal(
  diffActivityStates(before, onlyVolatileFieldsChanged).meaningful,
  false,
  "timestamps alone must not satisfy a Current Activity contract",
);

const afterLookup = state({
  context: {
    ...before.context,
    ongoing: {
      ...before.context.ongoing,
      primary: primaryActivity({
        state: {
          type: "reading",
          currentSentence: { index: 0, text: "A" },
          sentences: [],
          selectedLookup: { term: "aurora" },
        },
      }),
    },
  },
  recentFacts: [
    {
      id: "lookup-1",
      type: "reading.lookup_opened.v1",
      domain: "reading",
    },
  ],
});
const lookupDelta = diffActivityStates(before, afterLookup);
assert.equal(lookupDelta.meaningful, true);
assert.equal(lookupDelta.primaryChanged, true);
assert.deepEqual(
  lookupDelta.newFacts.map((fact) => fact.type),
  ["reading.lookup_opened.v1"],
);

const afterPattern = state({
  context: {
    ...before.context,
    recent: [
      {
        id: "replay-pattern-1",
        kind: "pattern",
        type: "media.segment_repeated.v1",
        domain: "media",
      },
    ],
  },
});
assert.deepEqual(
  diffActivityStates(before, afterPattern).newRecentItems.map(
    (item) => item.type,
  ),
  ["media.segment_repeated.v1"],
);

const companionBefore = source({
  ownerId: "web:podcast-provider",
  role: "companion",
  attention: "background",
  contribution: {
    id: "web:podcast-provider",
    platform: "desktop",
    domain: "podcast",
    activity: "listening",
    priority: 60,
    updatedAt: "2026-08-24T00:00:00.000Z",
    state: {
      type: "podcast_playback",
      playback: { isPlaying: true, positionSec: 12, playbackRate: 1 },
    },
  },
});
const companionAfter = {
  ...companionBefore,
  receivedAt: "2026-08-24T00:00:05.000Z",
  contribution: {
    ...companionBefore.contribution,
    updatedAt: "2026-08-24T00:00:05.000Z",
    state: {
      type: "podcast_playback",
      playback: { isPlaying: true, positionSec: 12, playbackRate: 1.5 },
    },
  },
};
const companionDelta = diffActivityStates(
  state({ sources: [before.sources[0], companionBefore] }),
  state({ sources: [before.sources[0], companionAfter] }),
);
assert.equal(companionDelta.primaryChanged, false);
assert.equal(companionDelta.sourcesChanged, true);
assert.equal(
  companionDelta.meaningful,
  true,
  "a semantic change in a companion Activity must satisfy the contract",
);

process.stdout.write("Current Activity contract harness tests passed.\n");
