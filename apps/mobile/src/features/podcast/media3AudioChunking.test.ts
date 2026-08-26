import { describe, expect, it } from "vitest";

import { readNativeMedia3Source } from "./media3NativeSourceTestHelper";

describe("Media3 Live CC PCM chunking", () => {
  it("emits exact 40ms PCM chunks at 16kHz", () => {
    const nativeSource = readNativeMedia3Source();

    const frames = Number(
      nativeSource
        .match(/MAX_OUTPUT_CHUNK_FRAMES\s*=\s*([0-9_]+)/)?.[1]
        ?.replaceAll("_", ""),
    );
    const sampleRate = Number(
      nativeSource
        .match(/TARGET_SAMPLE_RATE\s*=\s*([0-9_]+)/)?.[1]
        ?.replaceAll("_", ""),
    );

    expect((frames / sampleRate) * 1000).toBe(40);
  });
});

describe("Media3 podcast progress snapshots", () => {
  it("keeps scoped durable podcast facts separate from the diagnostic ledger", () => {
    const nativeSource = readNativeMedia3Source();

    expect(nativeSource).toContain("PodcastProgressSnapshotStore");
    expect(nativeSource).toContain("getPendingMedia3PodcastProgressSnapshots");
    expect(nativeSource).toContain("ackMedia3PodcastProgressSnapshots");
    expect(nativeSource).toContain("syncScopeId");
    expect(nativeSource).toContain("recordProgress");
    expect(nativeSource).toContain("recordCompletion");
    expect(nativeSource).toContain("commit()");
  });
});
