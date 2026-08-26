import { describe, expect, it } from "vitest";

import {
  MEDIA3_DIAGNOSTIC_EVENT_TYPES,
  MEDIA3_LEDGER_LOGGED_EVENT_TYPES,
  getContiguousMedia3LedgerAckSeq,
  getMedia3LedgerEventEpisodeId,
  getMedia3LedgerEventPositionSeconds,
  getMedia3LedgerSeq,
  isActionableMedia3LedgerEvent,
  parseMedia3EpisodeId,
} from "./media3Ledger";

describe("media3Ledger helpers", () => {
  it("parses positive ledger sequence numbers only", () => {
    expect(getMedia3LedgerSeq({ nativeSeq: 12 } as any)).toBe(12);
    expect(getMedia3LedgerSeq({ nativeSeq: "13" } as any)).toBe(13);
    expect(getMedia3LedgerSeq({ nativeSeq: 0 } as any)).toBeNull();
    expect(getMedia3LedgerSeq({ nativeSeq: "bad" } as any)).toBeNull();
  });

  it("acks only the contiguous processed or skippable ledger prefix", () => {
    const events = [
      { nativeSeq: 1 },
      { nativeSeq: 2 },
      { nativeSeq: 3 },
      { nativeSeq: 4 },
    ] as any[];

    expect(
      getContiguousMedia3LedgerAckSeq(events, new Set([1, 3]), new Set([2])),
    ).toBe(3);
  });

  it("does not ack across the first unhandled ledger gap", () => {
    const events = [
      { nativeSeq: 1 },
      { nativeSeq: 2 },
      { nativeSeq: 3 },
    ] as any[];

    expect(getContiguousMedia3LedgerAckSeq(events, new Set([1, 3]), new Set())).toBe(
      1,
    );
  });

  it("classifies actionable ledger events", () => {
    expect(isActionableMedia3LedgerEvent({ type: "item_completed" } as any)).toBe(
      true,
    );
    expect(
      isActionableMedia3LedgerEvent({ type: "playback_failed" } as any),
    ).toBe(true);
    expect(
      isActionableMedia3LedgerEvent({ type: "session_player_command" } as any),
    ).toBe(false);
  });

  it("keeps native startup recovery visible after the JS thread resumes", () => {
    expect(MEDIA3_DIAGNOSTIC_EVENT_TYPES.has("startup_stalled")).toBe(true);
    expect(MEDIA3_DIAGNOSTIC_EVENT_TYPES.has("initial_source_fallback")).toBe(
      true,
    );
    expect(MEDIA3_LEDGER_LOGGED_EVENT_TYPES.has("player_recovery_completed")).toBe(
      true,
    );
    expect(MEDIA3_LEDGER_LOGGED_EVENT_TYPES.has("playback_failed")).toBe(true);
  });

  it("normalizes ledger position and episode identifiers", () => {
    expect(
      getMedia3LedgerEventPositionSeconds({ positionMs: 12_500 } as any),
    ).toBe(12.5);
    expect(getMedia3LedgerEventPositionSeconds({ positionMs: -1 } as any)).toBe(0);
    expect(parseMedia3EpisodeId("podcast:42")).toBe(42);
    expect(parseMedia3EpisodeId("42")).toBe(42);
    expect(parseMedia3EpisodeId("podcast:not-number")).toBeNull();
    expect(getMedia3LedgerEventEpisodeId({ currentMediaId: "43" } as any)).toBe(
      43,
    );
  });
});
