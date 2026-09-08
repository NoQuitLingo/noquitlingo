import { fetchConditionalCacheJson } from "../conditionalJson";
import { CacheReadError } from "../errors";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

export type ReviewPreviewMode = "sentence" | "reading" | "podcast";
type Row = Record<string, unknown>;
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const row = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : invalid();
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const id = (value: unknown): number | string =>
  (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
  (typeof value === "string" && value.length > 0 && value.length <= 128)
    ? value
    : invalid();
const optionalText = (value: unknown) =>
  value == null ? undefined : text(value);
const items = (value: unknown, limit: number): unknown[] =>
  Array.isArray(value) && value.length <= limit ? value : invalid();

export interface SentenceReviewPreview {
  dueCount: number;
  items: Array<{
    id: number;
    sentence_text?: string;
    source_id?: string;
    source_title?: string;
    chapter_title?: string;
    cover_url: string | null;
    thumbnail_url: string | null;
  }>;
}
export interface ReviewPreviewMediaItem {
  id: number | string;
  title: string;
  subtitle?: string;
  metadata: {
    source_title?: string;
    image_url: string | null;
    thumbnail_url: string | null;
    cover_url: string | null;
  };
}
export interface ReadingReviewPreview {
  dueCount: number;
  totalCount: number;
  items: Array<ReviewPreviewMediaItem & { unit_source_id: string }>;
}
export interface PodcastReviewPreview {
  dueCount: number;
  newCount: number;
  items: Array<ReviewPreviewMediaItem & { episode_id: number }>;
}
export interface ReviewSyncStatus {
  pendingSyncCount: number;
  uploadFailedCount: number;
  /** Factual inventory changes trigger preview refresh; no job payload is kept. */
  inventoryKey: string;
}

export function projectSentenceReviewPreview(
  value: unknown,
): SentenceReviewPreview {
  const input = row(value);
  return {
    dueCount: count(input.count),
    items: items(input.items, 4).map((value) => {
      const item = row(value),
        itemId = count(item.id);
      if (!itemId) invalid();
      return {
        id: itemId,
        ...(item.sentence_text != null
          ? { sentence_text: text(item.sentence_text) }
          : {}),
        ...(item.source_id != null ? { source_id: text(item.source_id) } : {}),
        ...(item.source_title != null
          ? { source_title: text(item.source_title) }
          : {}),
        ...(item.chapter_title != null
          ? { chapter_title: text(item.chapter_title) }
          : {}),
        cover_url: cacheSafeResourceUrl(item.cover_url),
        thumbnail_url: cacheSafeResourceUrl(item.thumbnail_url),
      };
    }),
  };
}
export function projectReadingReviewPreview(
  value: unknown,
): ReadingReviewPreview {
  const input = row(value);
  return {
    dueCount: count(input.due_count),
    totalCount: count(input.total_count),
    items: items(input.items, 20).map((value) => {
      const item = row(value);
      const metadata = item.metadata == null ? {} : row(item.metadata);
      const cover = metadata.cover == null ? {} : row(metadata.cover);
      return {
        id: id(item.id),
        unit_source_id: text(item.unit_source_id),
        title: text(item.title),
        ...(item.subtitle != null ? { subtitle: text(item.subtitle) } : {}),
        metadata: {
          ...(metadata.source_title != null
            ? { source_title: text(metadata.source_title) }
            : {}),
          image_url: cacheSafeResourceUrl(
            cover.image_url ?? metadata.image_url,
          ),
          thumbnail_url: cacheSafeResourceUrl(
            cover.thumbnail_url ?? metadata.thumbnail_url,
          ),
          cover_url: cacheSafeResourceUrl(metadata.cover_url),
        },
      };
    }),
  };
}
export function projectPodcastReviewPreview(
  value: unknown,
): PodcastReviewPreview {
  const input = row(value);
  const clips = [input.first_due_clip, input.first_new_clip]
    .filter((clip) => clip != null)
    .map(row);
  const seen = new Set<number | string>();
  return {
    dueCount: count(input.due_count),
    newCount: count(input.new_count),
    items: clips.flatMap((clip) => {
      const clipId = id(clip.id);
      if (seen.has(clipId)) return [];
      seen.add(clipId);
      const episodeId = count(clip.episode_id);
      if (!episodeId) invalid();
      const subtitle = optionalText(clip.source_title);
      return [
        {
          id: clipId,
          episode_id: episodeId,
          title: text(clip.title),
          ...(subtitle != null ? { subtitle } : {}),
          metadata: {
            ...(subtitle != null ? { source_title: subtitle } : {}),
            thumbnail_url: `/api/podcast/episode/${episodeId}/artwork?variant=thumb`,
            image_url: `/api/podcast/episode/${episodeId}/artwork?variant=large`,
            cover_url: null,
          },
        },
      ];
    }),
  };
}
export function projectReviewSyncStatus(value: unknown): ReviewSyncStatus {
  const input = row(value),
    preview = projectPodcastReviewPreview(value);
  return {
    pendingSyncCount: count(input.pending_sync_count),
    uploadFailedCount: count(input.upload_failed_count),
    inventoryKey: JSON.stringify([
      preview.dueCount,
      preview.newCount,
      preview.items.map((item) => item.id),
    ]),
  };
}

export const REVIEW_PREVIEW_PATHS = {
  sentence: "/api/review/queue?limit=4",
  reading: "/api/reading-review/queue?limit=20",
  podcast: "/api/podcast-review/inventory",
} as const;

function resource<T>(
  request: NavigationRequest,
  mode: ReviewPreviewMode,
  locale: string,
  project: (value: unknown) => T,
  unproject: (value: T) => unknown,
): CacheResource<T> {
  return {
    domain: "review-preview",
    representation: `review-hub-${mode}-v1`,
    id: mode,
    parameters: { locale },
    validate: (value): value is T => {
      try {
        return (
          JSON.stringify(project(unproject(value as T))) ===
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
        request: (init) => request(REVIEW_PREVIEW_PATHS[mode], init),
        project,
      }),
  };
}
export function sentenceReviewPreviewResource(
  request: NavigationRequest,
  locale: string,
) {
  return resource(
    request,
    "sentence",
    locale,
    projectSentenceReviewPreview,
    (value) => ({ count: value.dueCount, items: value.items }),
  );
}
export function readingReviewPreviewResource(
  request: NavigationRequest,
  locale: string,
) {
  return resource(
    request,
    "reading",
    locale,
    projectReadingReviewPreview,
    (value) => ({
      due_count: value.dueCount,
      total_count: value.totalCount,
      items: value.items,
    }),
  );
}
export function podcastReviewPreviewResource(
  request: NavigationRequest,
  locale: string,
) {
  return resource(
    request,
    "podcast",
    locale,
    projectPodcastReviewPreview,
    (value) => ({
      due_count: value.dueCount,
      new_count: value.newCount,
      first_due_clip: value.items[0]
        ? { ...value.items[0], source_title: value.items[0].subtitle }
        : null,
      first_new_clip: value.items[1]
        ? { ...value.items[1], source_title: value.items[1].subtitle }
        : null,
    }),
  );
}
