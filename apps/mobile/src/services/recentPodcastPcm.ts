import { Buffer } from "buffer";
import type { PodcastAlignmentWindow } from "@noquitlingo/shared";
import type { Media3PcmChunk } from "../features/podcast/media3Audio";

type Chunk = { start: number; end: number; bytes: Uint8Array };

/** Bounded decoded history, cropped at the playhead so queued audio is excluded. */
export class RecentPodcastPcm {
  private chunks: Chunk[] = [];
  private tapGeneration = -1;
  private sourceGeneration: number | null = null;
  private sourceEpoch = 0;
  private sequence = -1;
  private epoch = 0;

  invalidateSource() {
    this.sourceEpoch++;
    this.reset();
  }

  reset() {
    this.chunks = [];
    this.sequence = -1;
    this.epoch++;
  }

  push(chunk: Media3PcmChunk) {
    if (chunk.sourceGeneration !== this.sourceGeneration) {
      this.sourceGeneration = chunk.sourceGeneration;
      this.invalidateSource();
    }
    const previous = this.chunks.at(-1);
    if (
      chunk.tapGeneration !== this.tapGeneration ||
      (this.sequence >= 0 && chunk.sequence !== this.sequence + 1) ||
      (previous && Math.abs(chunk.mediaStartTime - previous.end) > 0.02)
    ) {
      this.reset();
    }
    this.tapGeneration = chunk.tapGeneration;
    this.sequence = chunk.sequence;
    const bytes = Buffer.from(chunk.pcm16Base64, "base64");
    if (
      chunk.sampleRate !== 16000 ||
      chunk.channelCount !== 1 ||
      !Number.isFinite(chunk.mediaStartTime) ||
      !Number.isFinite(chunk.mediaEndTime) ||
      chunk.mediaStartTime < 0 ||
      chunk.mediaEndTime <= chunk.mediaStartTime ||
      bytes.length % 2 ||
      !bytes.length ||
      Math.abs(
        bytes.length / 32000 - (chunk.mediaEndTime - chunk.mediaStartTime),
      ) > 0.02
    ) {
      this.reset();
      return;
    }
    this.chunks.push({
      start: chunk.mediaStartTime,
      end: chunk.mediaEndTime,
      bytes,
    });
    // Leave room for decoded-ahead audio while retaining the requested history.
    const cutoff = chunk.mediaEndTime - 45;
    while (this.chunks.length && this.chunks[0].end < cutoff)
      this.chunks.shift();
    if (this.chunks.length > 2048) this.reset();
  }

  snapshot(
    seconds: 15 | 30,
    position: number,
  ):
    | (PodcastAlignmentWindow &
        Pick<Media3PcmChunk, "sourceGeneration" | "tapGeneration">)
    | null {
    const last = this.chunks.at(-1);
    const sourceGeneration = this.sourceGeneration;
    if (
      !last ||
      sourceGeneration === null ||
      !Number.isFinite(position) ||
      position - last.end > 0.5
    )
      return null;
    const end = Math.min(position, last.end);
    const start = end - seconds;
    if (start < 0 || this.chunks[0].start > start + 0.01) return null;
    const outputFrames = seconds * 16000;
    const output = Buffer.alloc(outputFrames * 2);
    let writtenFrames = 0;
    for (const chunk of this.chunks) {
      if (chunk.end <= start || chunk.start >= end) continue;
      const first = Math.max(0, Math.round((chunk.start - start) * 16000));
      const stop = Math.min(
        outputFrames,
        Math.round((chunk.end - start) * 16000),
      );
      // Rounded packet boundaries may differ by one output frame. Larger
      // gaps are missing audio, not resampling drift that we can interpolate.
      if (first > writtenFrames + 1) return null;
      const sourceFrames = chunk.bytes.length / 2;
      const source = new DataView(
        chunk.bytes.buffer,
        chunk.bytes.byteOffset,
        chunk.bytes.byteLength,
      );
      // Media3 rounds each resampled packet's frame count independently. Map
      // its actual frames through native media time instead of accumulating
      // those fractional losses by concatenating at a nominal 16 kHz.
      for (; writtenFrames < stop; writtenFrames++) {
        const mediaTime = start + writtenFrames / 16000;
        const sourceFrame = Math.max(
          0,
          Math.min(
            sourceFrames - 1,
            ((mediaTime - chunk.start) / (chunk.end - chunk.start)) *
              sourceFrames,
          ),
        );
        const left = Math.floor(sourceFrame);
        const right = Math.min(left + 1, sourceFrames - 1);
        const leftValue = source.getInt16(left * 2, true);
        const rightValue = source.getInt16(right * 2, true);
        output.writeInt16LE(
          Math.round(
            leftValue + (rightValue - leftValue) * (sourceFrame - left),
          ),
          writtenFrames * 2,
        );
      }
    }
    if (writtenFrames !== outputFrames) return null;
    const epoch = this.epoch;
    const sourceEpoch = this.sourceEpoch;
    return {
      pcmBase64: output.toString("base64"),
      mediaStartSeconds: start,
      mediaEndSeconds: end,
      sourceGeneration,
      tapGeneration: this.tapGeneration,
      isCurrent: () => this.epoch === epoch,
      // Pause/seek/rate changes retire live history, not already copied audio.
      isSameSource: () => this.sourceEpoch === sourceEpoch,
    };
  }
}
