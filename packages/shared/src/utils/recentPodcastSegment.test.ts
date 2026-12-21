import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildRecentPodcastLookup,
  prepareRecentPodcastClip,
  prepareRecentPodcastMedia,
  recentPodcastWords,
} from "./recentPodcastSegment";
import type { RecentPodcastSegment } from "../hooks/usePodcastRecentTranscription";
import { buildEffectiveHighlightSets } from "./highlightState";

const segment: RecentPodcastSegment = {
  captureId: "fixed-capture",
  contentLanguage: "en-US",
  episodeId: 42,
  startSeconds: 100,
  endSeconds: 115,
  transcript: "I've learned about co-operation.",
  timedSpans: [{ text_start: 5, text_end: 12, start_ms: 650, end_ms: 1200 }],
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
      content_language: "en-US",
      learning_language: "en",
      start_seconds: 100,
      end_seconds: 115,
      transcript: segment.transcript,
      timed_spans: [
        { text_start: 5, text_end: 12, start_ms: 650, end_ms: 1200 },
      ],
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
  it("matches shared word highlights without changing transcript text or offsets", () => {
    const transcript = "I’ve learned. CO-OP: I’ve grown.";
    const highlights = buildEffectiveHighlightSets({
      schema_version: 3,
      learning_language: "en",
      revision: "v3:sha256:" + "a".repeat(64),
      generated_at: "2026-01-01T00:00:00.000Z",
      unfamiliar: { words: ["i've", "learned"], phrases: [] },
      wordbook: { words: ["co-op", "learned"], phrases: [] },
      mastered: { words: ["learned"], phrases: [] },
    });
    const tokens = recentPodcastWords(transcript, highlights);
    expect(tokens.map((token) => token.text).join("")).toBe(transcript);
    expect(
      tokens
        .filter((token) => token.highlight)
        .map(({ text, offset, highlight }) => [text, offset, highlight]),
    ).toEqual([
      ["I’ve", 0, "study"],
      ["CO-OP", 14, "wordbook"],
      ["I’ve", 21, "study"],
    ]);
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
    expect(result.source).toMatchObject({
      resourceId: "42",
      content_language: "en-US",
      learning_language: "en",
      contentRevision: segment.captureId,
    });
  });

  it("keeps unsupported captures playable without admitting learning actions", () => {
    const foreign = { ...segment, contentLanguage: "fr" };
    const media = prepareRecentPodcastMedia(foreign);
    expect(media.replay.wav.byteLength).toBe(480044);
    expect(media.prepared).toBeNull();
    expect(() =>
      buildRecentPodcastLookup(foreign, "mot", 0, "Épisode"),
    ).toThrow("unsupported_language");
  });
});
