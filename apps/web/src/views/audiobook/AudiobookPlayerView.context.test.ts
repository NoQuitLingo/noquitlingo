import { describe, expect, it } from "vitest";

import {
  createAudiobookLookupContextEvent,
  createAudiobookReplayContextEvent,
} from "./AudiobookPlayerView";

const resource = {
  type: "audiobook_chapter",
  id: "audiobook:context-book:track:0",
  title: "Context Book",
} as const;

describe("AudiobookPlayerView Context adapters", () => {
  it("maps a clicked transcript word to media.lookup.v1", () => {
    expect(
      createAudiobookLookupContextEvent({
        resource,
        term: "glow",
        sentence: "The horizon began to glow.",
        segmentIndex: 2,
        startSec: 8,
        endSec: 12,
      }),
    ).toMatchObject({
      type: "media.lookup.v1",
      sourceId: "web:audiobook-player",
      payload: {
        term: "glow",
        sentenceIndex: 2,
        startSec: 8,
        endSec: 12,
      },
    });
  });

  it("maps renderer rewind and loop callbacks to media.segment_replayed.v1", () => {
    expect(
      createAudiobookReplayContextEvent({
        resource,
        replay: {
          trigger: "loop",
          triggerDetail: "segment_loop_replay",
          startSec: 8,
          endSec: 12,
        },
        fallbackSegmentIndex: 2,
      }),
    ).toMatchObject({
      type: "media.segment_replayed.v1",
      sourceId: "web:audiobook-player",
      payload: {
        segmentIndex: 2,
        trigger: "loop",
        triggerDetail: "segment_loop_replay",
      },
    });
  });
});
