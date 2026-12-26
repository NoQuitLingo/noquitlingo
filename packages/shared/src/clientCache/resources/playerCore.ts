import {
  projectTimedSpans,
  type ClipTimedSpans,
} from "../../utils/clipTranscriptTiming";
import { CacheReadError } from "../errors";
import { fetchConditionalCacheJson } from "../conditionalJson";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

export interface PlayerCoreOptions {
  sourceType: "podcast" | "audiobook";
  contentId: string;
  trackIndex?: number;
  locale: string;
}

/** Content only. Playback credentials, cursors and provider jobs have live owners. */
export interface PlayerCore {
  id: string;
  source_type: "podcast" | "audiobook";
  title: string;
  blocks: Array<{
    type: "audio_segment";
    text: string;
    start_time: number;
    end_time: number;
    timed_spans?: ClipTimedSpans;
    sentences?: string[];
    block_id?: string;
    anchor_id?: string;
  }>;
  language?: string;
  audio_url?: string;
  metadata: Record<string, unknown> & {
    tracks?: Array<{ index: number; title: string }>;
    track_count?: number;
    track_index?: number;
    book_id?: string;
    subtitle_revision?: string;
  };
}

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const string = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : invalid();

export function projectPlayerCore(
  input: unknown,
  options: PlayerCoreOptions,
): PlayerCore {
  const row = object(input);
  const track = options.trackIndex ?? 0;
  const expectedId =
    options.sourceType === "podcast"
      ? `podcast:${options.contentId}`
      : `audiobook:${options.contentId}:${track}`;
  if (
    row.id !== expectedId ||
    row.source_type !== options.sourceType ||
    !Array.isArray(row.blocks)
  )
    invalid();
  const metadata: Record<string, unknown> = {};
  const rawMetadata = row.metadata == null ? {} : object(row.metadata);
  if (rawMetadata.local_content_revision != null) {
    const revision = string(rawMetadata.local_content_revision);
    if (!/^[a-f0-9]{64}$/.test(revision)) invalid();
    metadata.local_content_revision = revision;
  }
  for (const key of ["language_rule_version", "processor_version"])
    if (rawMetadata[key] != null) metadata[key] = number(rawMetadata[key]);
  for (const key of [
    "audio_language",
    "content_language",
    "raw_language_tag",
    "language_source",
    "language_revision",
    "feed_title",
    "book_title",
    "author",
    "published_at",
  ])
    if (rawMetadata[key] != null) metadata[key] = string(rawMetadata[key]);
  for (const key of ["duration_seconds", "start_time", "end_time"])
    if (rawMetadata[key] != null) metadata[key] = number(rawMetadata[key]);
  for (const key of [
    "image_url",
    "cover_url",
    "artwork_url",
    "thumbnail_url",
  ]) {
    const url = cacheSafeResourceUrl(rawMetadata[key]);
    if (url) metadata[key] = url;
  }
  if (options.sourceType === "podcast") {
    if (rawMetadata.transcript_revision != null) {
      const revision = string(rawMetadata.transcript_revision);
      if (!/^(missing|legacy|[a-f0-9]{64})$/.test(revision)) invalid();
      metadata.transcript_revision = revision;
    }
    metadata.episode_id = Number(options.contentId);
    if (rawMetadata.feed_id != null) {
      const feedId = number(rawMetadata.feed_id);
      if (!Number.isSafeInteger(feedId) || feedId < 1) invalid();
      metadata.feed_id = feedId;
    }
  } else {
    metadata.book_id = options.contentId;
    metadata.track_index = track;
    // These are content identity, not a choice or permission to mutate. Retain
    // them so readers never invent a chapter identity from its display index.
    for (const key of ["track_id", "media_revision", "source_revision"]) {
      if (rawMetadata[key] != null) metadata[key] = string(rawMetadata[key]);
    }
    if (rawMetadata.managed != null) {
      if (typeof rawMetadata.managed !== "boolean") invalid();
      metadata.managed = rawMetadata.managed;
    }
    if (rawMetadata.subtitle_revision != null) {
      const revision = string(rawMetadata.subtitle_revision);
      if (!/^(missing|[a-f0-9]{64})$/.test(revision)) invalid();
      metadata.subtitle_revision = revision;
    }
    if (rawMetadata.track_count != null) {
      const count = number(rawMetadata.track_count);
      if (!Number.isSafeInteger(count) || count <= track) invalid();
      metadata.track_count = count;
    }
    if (rawMetadata.tracks != null) {
      if (!Array.isArray(rawMetadata.tracks)) invalid();
      metadata.tracks = (rawMetadata.tracks as unknown[]).map((value) => {
        const item = object(value);
        const index = number(item.index);
        if (!Number.isSafeInteger(index)) invalid();
        return { index, title: string(item.title) };
      });
    }
  }
  if (rawMetadata.capabilities != null) {
    const source = object(rawMetadata.capabilities);
    const capabilities: Record<string, boolean> = {};
    for (const key of [
      "has_catalog",
      "has_units",
      "has_text",
      "has_segments",
      "has_audio",
      "has_images",
      "has_timeline",
      "has_region_alignment",
      "supports_tts_fallback",
      "supports_highlight",
      "supports_sentence_study",
    ]) {
      if (source[key] == null) continue;
      if (typeof source[key] !== "boolean") invalid();
      capabilities[key] = source[key] as boolean;
    }
    metadata.capabilities = capabilities;
  }
  const result: PlayerCore = {
    id: expectedId,
    source_type: options.sourceType,
    title: string(row.title),
    blocks: (row.blocks as unknown[]).map((value) => {
      const block = object(value);
      if (block.type !== "audio_segment") invalid();
      const start = number(block.start_time);
      const end = number(block.end_time);
      if (end <= start) invalid();
      const projected: PlayerCore["blocks"][number] = {
        type: "audio_segment",
        text: block.text == null ? "" : string(block.text),
        start_time: start,
        end_time: end,
      };
      if (options.sourceType === "podcast" && block.timed_spans != null) {
        const spans = projectTimedSpans(
          block.timed_spans,
          projected.text,
          Math.round(start * 1000),
          Math.round(end * 1000),
        );
        if (spans) projected.timed_spans = spans;
      }
      if (block.sentences != null) {
        if (!Array.isArray(block.sentences)) invalid();
        projected.sentences = (block.sentences as unknown[]).map(string);
      }
      for (const key of ["block_id", "anchor_id"] as const)
        if (block[key] != null) projected[key] = string(block[key]);
      return projected;
    }),
    metadata,
  };
  if (row.language != null) result.language = string(row.language);
  // Audiobook provider URLs identify a track (and optional cue fragment), not
  // credentials. Keep only its canonical relative route: never a restart-varying
  // loopback port, local file path, CDN URL or signed playback URL.
  if (options.sourceType === "audiobook" && typeof row.audio_url === "string") {
    const safe = cacheSafeResourceUrl(row.audio_url);
    const path = `/api/content/audiobook/${options.contentId}/audio?track=${track}`;
    const encodedPath = `/api/content/audiobook/${encodeURIComponent(options.contentId)}/audio?track=${track}`;
    if (
      safe &&
      [path, encodedPath].some(
        (prefix) =>
          safe === prefix ||
          (safe.startsWith(`${prefix}#t=`) &&
            /^\d+(?:\.\d+)?(?:,\d+(?:\.\d+)?)?$/.test(
              safe.slice(prefix.length + 3),
            )),
      )
    )
      result.audio_url = safe;
  }
  return result;
}

export function playerCoreResource(
  request: NavigationRequest,
  options: PlayerCoreOptions,
): CacheResource<PlayerCore> {
  const track = options.trackIndex ?? 0;
  if (
    !options.contentId ||
    !Number.isSafeInteger(track) ||
    track < 0 ||
    (options.sourceType === "podcast" &&
      (!/^[1-9]\d*$/.test(options.contentId) ||
        !Number.isSafeInteger(Number(options.contentId))))
  )
    invalid();
  const path = `/api/content/player/${options.sourceType}/${encodeURIComponent(options.contentId)}${options.sourceType === "audiobook" ? `?track=${track}&core=true` : "?core=true"}`;
  return {
    domain: "player-core",
    representation: "player-core-v1",
    id: `${options.sourceType}:${options.contentId}`,
    parameters: { track },
    validate: (value): value is PlayerCore => {
      try {
        return (
          JSON.stringify(projectPlayerCore(value, options)) ===
          JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        content: {
          key: `player-core/${encodeURIComponent(options.sourceType === "podcast" ? `podcast:${options.contentId}` : `audiobook:${options.contentId}:${track}`)}/v1`,
          revisionOf: (data) =>
            String(data.metadata.local_content_revision ?? "missing"),
        },
        maxResponseBytes: 8 * 1024 * 1024,
        request: (init) => request(path, init),
        project: (value) => projectPlayerCore(value, options),
      }),
  };
}
