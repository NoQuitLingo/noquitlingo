import assert from "node:assert/strict";

import { diffContextStates } from "./context-contract-harness.mjs";

function state(overrides = {}) {
  return {
    activeSource: {
      ownerId: "web:reading-mode",
      domain: "reading",
      role: "primary",
      attention: "focused",
      producerId: "desktop-renderer",
      producerInstanceId: "renderer-1",
      receivedAt: "2026-08-24T00:00:00.000Z",
      surface: {
        id: "web:reading-mode",
        kind: "reading",
        priority: 50,
        updatedAt: "2026-08-24T00:00:00.000Z",
        resource: { type: "article", id: "article-1" },
        focus: { type: "reading", currentSentence: { index: 0, text: "A" } },
      },
    },
    route: { type: "route", pathname: "/reading" },
    recentEvents: [],
    derivedSignals: [],
    coverageGap: { active: false },
    ...overrides,
  };
}

const before = state();
const onlyVolatileFieldsChanged = state({
  activeSource: {
    ...before.activeSource,
    receivedAt: "2026-08-24T00:00:05.000Z",
    surface: {
      ...before.activeSource.surface,
      updatedAt: "2026-08-24T00:00:05.000Z",
    },
  },
});
assert.equal(
  diffContextStates(before, onlyVolatileFieldsChanged).meaningful,
  false,
  "timestamps alone must not satisfy a Context contract",
);

const afterLookup = state({
  activeSource: {
    ...before.activeSource,
    surface: {
      ...before.activeSource.surface,
      focus: {
        type: "reading",
        currentSentence: { index: 0, text: "A" },
        selectedLookup: { term: "aurora" },
      },
    },
  },
  recentEvents: [
    {
      id: "lookup-1",
      type: "reading.lookup.v1",
      domain: "reading",
    },
  ],
});
const lookupDelta = diffContextStates(before, afterLookup);
assert.equal(lookupDelta.meaningful, true);
assert.equal(lookupDelta.currentChanged, true);
assert.deepEqual(
  lookupDelta.newEvents.map((event) => event.type),
  ["reading.lookup.v1"],
);

const afterSignal = state({
  derivedSignals: [
    {
      id: "replay-signal-1",
      type: "media.segment_repeated.v1",
      domain: "media",
    },
  ],
});
assert.deepEqual(
  diffContextStates(before, afterSignal).newSignals.map(
    (signal) => signal.type,
  ),
  ["media.segment_repeated.v1"],
);

const companionBefore = {
  ...before.activeSource,
  ownerId: "web:podcast-provider",
  domain: "podcast",
  role: "companion",
  attention: "background",
  surface: {
    ...before.activeSource.surface,
    id: "web:podcast-provider",
    kind: "global_media",
    focus: {
      type: "global_media",
      playback: { isPlaying: true, positionSec: 12, playbackRate: 1 },
    },
  },
};
const companionAfter = {
  ...companionBefore,
  receivedAt: "2026-08-24T00:00:05.000Z",
  surface: {
    ...companionBefore.surface,
    updatedAt: "2026-08-24T00:00:05.000Z",
    focus: {
      type: "global_media",
      playback: { isPlaying: true, positionSec: 12, playbackRate: 1.5 },
    },
  },
};
const companionDelta = diffContextStates(
  state({ sources: [before.activeSource, companionBefore] }),
  state({ sources: [before.activeSource, companionAfter] }),
);
assert.equal(companionDelta.currentChanged, false);
assert.equal(companionDelta.sourcesChanged, true);
assert.equal(
  companionDelta.meaningful,
  true,
  "a semantic change in a non-active companion Source must satisfy the contract",
);

process.stdout.write("Context contract harness tests passed.\n");
