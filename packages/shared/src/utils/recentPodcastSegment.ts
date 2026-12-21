import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PodcastRecentClipRequest } from "@lumoralingo/api";
import type {
  RecentPodcastReplayAudio,
  RecentPodcastSegment,
} from "../hooks/usePodcastRecentTranscription";
import type { OpenLookupInput } from "../contextualLookup/contracts";
import type { EffectiveHighlightSets } from "./highlightState";
import { tokenize } from "@lumoralingo/language-core";
import { subtitleLanguage, subtitleLookupSource } from "./mediaLanguage";

export function recentPodcastLanguage(segment: RecentPodcastSegment | null) {
  return subtitleLanguage({ content_language: segment?.contentLanguage }, [
    { text: segment?.transcript },
  ]);
}

export function recentPodcastWords(
  transcript: string,
  highlights?: Pick<EffectiveHighlightSets, "studyWordSet" | "wordbookWordSet">,
) {
  const output: {
    text: string;
    offset: number;
    isWord: boolean;
    highlight?: "study" | "wordbook";
  }[] = [];
  let cursor = 0;
  for (const token of tokenize(transcript)) {
    if (token.start > cursor)
      output.push({
        text: transcript.slice(cursor, token.start),
        offset: cursor,
        isWord: false,
      });
    const term = token.canonicalText;
    output.push({
      text: token.text,
      offset: token.start,
      isWord: true,
      highlight: highlights?.studyWordSet.has(term)
        ? "study"
        : highlights?.wordbookWordSet.has(term)
          ? "wordbook"
          : undefined,
    });
    cursor = token.end;
  }
  if (cursor < transcript.length)
    output.push({
      text: transcript.slice(cursor),
      offset: cursor,
      isWord: false,
    });
  return output;
}

export function buildRecentPodcastLookup(
  segment: RecentPodcastSegment,
  word: string,
  offset: number,
  title: string,
): OpenLookupInput {
  const { contentLanguage, learningLanguage } = recentPodcastLanguage(segment);
  if (!learningLanguage) throw new Error("unsupported_language");
  // A local text window, not invented episode segments or word timestamps.
  const start = Math.max(
    0,
    Math.min(offset - 250, segment.transcript.length - 600),
  );
  const sentence = segment.transcript.slice(start, start + 600).trim();
  return {
    text: word,
    sentence,
    sceneKind: "podcast",
    source: {
      ...subtitleLookupSource(
        contentLanguage,
        learningLanguage,
        segment.captureId,
      ),
      sourceType: "podcast",
      resourceId: String(segment.episodeId),
      sourceId: `podcast:${segment.episodeId}:recent:${segment.captureId}`,
      sourceTitle: title,
    },
    location: {
      startSeconds: segment.startSeconds,
      endSeconds: segment.endSeconds,
    },
    contextWindow: [
      {
        text: sentence,
        startSeconds: segment.startSeconds,
        endSeconds: segment.endSeconds,
      },
    ],
  };
}

export type PreparedRecentPodcastClip = Readonly<{
  episodeId: number;
  request: PodcastRecentClipRequest;
  wav: Uint8Array<ArrayBuffer>;
}>;
export type RecentPodcastReplay = Readonly<{
  request: Pick<
    PodcastRecentClipRequest,
    "capture_id" | "start_seconds" | "end_seconds"
  >;
  wav: Uint8Array<ArrayBuffer>;
}>;
export type RecentPodcastClipSaveResult = { status: "saved" | "pending" };

function encodePcm16Wav(pcm: string, sampleRate: number, channelCount: number) {
  const frameBytes = channelCount * 2;
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  const tag = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      wav[offset + i] = value.charCodeAt(i);
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * frameBytes, true);
  view.setUint16(32, frameBytes, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, pcm.length, true);
  for (let i = 0; i < pcm.length; i++) wav[44 + i] = pcm.charCodeAt(i);
  return wav;
}

/** Legacy or invalid local capture falls back to the prepared speech WAV. */
export function prepareRecentPodcastReplayWav(
  audio: RecentPodcastReplayAudio | undefined,
  duration: number,
): Uint8Array<ArrayBuffer> | null {
  if (!audio) return null;
  const { pcm16Base64, sampleRate, channelCount } = audio;
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < 8000 ||
    sampleRate > 96000 ||
    (channelCount !== 1 && channelCount !== 2) ||
    !Number.isFinite(duration) ||
    duration < 14.9 ||
    duration > 15.1 ||
    typeof pcm16Base64 !== "string" ||
    pcm16Base64.length > 4 * Math.ceil((16 * sampleRate * channelCount * 2) / 3)
  )
    return null;
  try {
    const pcm = atob(pcm16Base64);
    const frameBytes = channelCount * 2;
    if (
      pcm.length % frameBytes ||
      Math.abs(pcm.length / (sampleRate * frameBytes) - duration) > 0.025
    )
      return null;
    return encodePcm16Wav(pcm, sampleRate, channelCount);
  } catch {
    return null;
  }
}

/** Save retains the exact prepared speech bytes, independently of local replay. */
export function prepareRecentPodcastClip(
  segment: RecentPodcastSegment,
): PreparedRecentPodcastClip {
  const { prepared } = prepareRecentPodcastMedia(segment);
  if (!prepared) throw new Error("unsupported_language");
  return prepared;
}

export function prepareRecentPodcastMedia(segment: RecentPodcastSegment): {
  replay: RecentPodcastReplay;
  prepared: PreparedRecentPodcastClip | null;
} {
  const audio = segment.audio;
  if (
    audio.encoding !== "pcm_s16le" ||
    audio.sample_rate_hz !== 16000 ||
    audio.channels !== 1 ||
    audio.pcm_base64.length > 700_000
  )
    throw new Error("Invalid prepared audio");
  const pcm = atob(audio.pcm_base64);
  if (
    pcm.length % 2 ||
    pcm.length < 32_000 * 14.4 ||
    pcm.length > 32_000 * 15.5 ||
    Math.abs(pcm.length / 32_000 - audio.duration_seconds) > 0.001
  )
    throw new Error("Invalid prepared audio duration");
  const wav = encodePcm16Wav(pcm, 16000, 1);
  const request = {
    capture_id: segment.captureId,
    start_seconds: segment.startSeconds,
    end_seconds: segment.endSeconds,
  };
  const { contentLanguage, learningLanguage } = recentPodcastLanguage(segment);
  return {
    replay: { request, wav },
    prepared: learningLanguage
      ? {
          episodeId: segment.episodeId,
          wav,
          request: {
            ...request,
            learning_language: learningLanguage,
            content_language: contentLanguage,
            transcript: segment.transcript,
            ...(segment.timedSpans?.length
              ? { timed_spans: segment.timedSpans }
              : {}),
            source_sha256: bytesToHex(sha256(wav)),
          },
        }
      : null,
  };
}
