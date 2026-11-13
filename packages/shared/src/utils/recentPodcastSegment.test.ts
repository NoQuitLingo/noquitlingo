import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildRecentPodcastLookup,
  prepareRecentPodcastClip,
  recentPodcastWords,
} from "./recentPodcastSegment";
import type { RecentPodcastSegment } from "../hooks/usePodcastRecentTranscription";

const segment: RecentPodcastSegment = {
  captureId: "fixed-capture",
  episodeId: 42,
  startSeconds: 100,
  endSeconds: 115,
  transcript: "I've learned about co-operation.",
  audio: {
    pcm_base64: Buffer.alloc(480000).toString("base64"),
    duration_seconds: 15,
    sample_rate_hz: 16000,
    channels: 1,
    encoding: "pcm_s16le",
  },
};

describe("recent podcast clip payload", () => {
  it("wraps the returned PCM as a playable WAV and hashes the actual upload bytes", () => {
    const result = prepareRecentPodcastClip(segment);
    const wav = Buffer.from(result.wav);
    expect(wav.length).toBe(480044);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 16)).toBe("WAVEfmt ");
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt32LE(40)).toBe(480000);
    expect(wav.subarray(44)).toEqual(
      Buffer.from(segment.audio.pcm_base64, "base64"),
    );
    expect(result.request).toEqual({
      capture_id: "fixed-capture",
      start_seconds: 100,
      end_seconds: 115,
      transcript: segment.transcript,
      source_sha256: createHash("sha256").update(wav).digest("hex"),
    });
    expect(() =>
      prepareRecentPodcastClip({
        ...segment,
        audio: {
          ...segment.audio,
          pcm_base64: Buffer.alloc(160000).toString("base64"),
          duration_seconds: 5,
        },
      }),
    ).toThrow();
  });
  it("preserves word boundaries and locates a late word without invented timing", () => {
    const tokens = recentPodcastWords(segment.transcript);
    expect(tokens.map((item) => item.text).join("")).toBe(segment.transcript);
    expect(
      tokens.filter((item) => item.isWord).map((item) => item.text),
    ).toEqual(["I've", "learned", "about", "co-operation"]);
    const transcript = "context ".repeat(440) + "needle at the end.";
    const result = buildRecentPodcastLookup(
      { ...segment, transcript },
      "needle",
      transcript.indexOf("needle"),
      "Test episode",
    );
    expect(result.sentence).toContain("needle");
    expect(result.sentence!.length).toBeLessThanOrEqual(600);
    expect(result.location).toEqual({ startSeconds: 100, endSeconds: 115 });
    expect(result.contextWindow).toHaveLength(1);
    expect(result.source?.resourceId).toBe("42");
  });
});
