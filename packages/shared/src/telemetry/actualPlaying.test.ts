import { describe, expect, it } from "vitest";
import { parseActualPlayingSnapshot } from "./actualPlaying";

describe("native actual-playing scalar boundary", () => {
  const sample = { epoch: "run-a", sampledAtMs: 5_000, actualPlayingMs: 2_000 };

  it("copies only ephemeral elapsed scalars", () => {
    expect(
      parseActualPlayingSnapshot({ ...sample, mediaId: "private" }),
    ).toEqual(sample);
  });

  it("rejects absent, malformed and impossible native measurements", () => {
    for (const value of [
      undefined,
      null,
      {},
      { ...sample, epoch: "" },
      { ...sample, epoch: "x".repeat(65) },
      { ...sample, sampledAtMs: NaN },
      { ...sample, sampledAtMs: Number.MAX_SAFE_INTEGER + 1 },
      { ...sample, actualPlayingMs: -1 },
      { ...sample, actualPlayingMs: Infinity },
      { ...sample, actualPlayingMs: 5_001 },
    ])
      expect(parseActualPlayingSnapshot(value)).toBeNull();
  });
});
