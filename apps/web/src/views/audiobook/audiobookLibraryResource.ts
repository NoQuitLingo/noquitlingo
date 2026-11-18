import type { AudiobookLibraryItem } from "../../api/audiobook";
import {
  CacheReadError,
  cacheSafeResourceUrl,
  fetchConditionalCacheJson,
  type CacheResource,
  type NavigationRequest,
} from "@lumoralingo/shared/client-cache";

type Core = Pick<
  AudiobookLibraryItem,
  | "id"
  | "title"
  | "author"
  | "canonical_id"
  | "track_count"
  | "has_subtitles"
  | "transcript_status"
  | "cover_image_url"
  | "publisher"
  | "subscribed"
  | "feed_id"
  | "source_kind"
  | "provenance_label"
>;
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
function project(value: unknown): Core[] {
  const source = Array.isArray(value)
    ? value
    : value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>).items
      : null;
  if (!Array.isArray(source)) return invalid();
  return source.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return invalid();
    const row = value as Record<string, unknown>;
    if (
      typeof row.id !== "string" ||
      !row.id.trim() ||
      typeof row.title !== "string"
    )
      return invalid();
    const result: Core = {
      id: row.id,
      title: row.title,
      // Completed transcript availability is content; pending/failed jobs have
      // their existing live owner and must not be revived from a library cache.
      transcript_status:
        row.transcript_status === "completed" || row.has_subtitles === true
          ? "completed"
          : "none",
    };
    for (const field of [
      "author",
      "canonical_id",
      "publisher",
      "provenance_label",
    ] as const) {
      if (row[field] != null) {
        if (typeof row[field] !== "string") return invalid();
        result[field] = row[field] as string;
      }
    }
    if (row.source_kind != null) {
      if (!["operator", "managed", "rss"].includes(String(row.source_kind)))
        return invalid();
      result.source_kind = row.source_kind as Core["source_kind"];
    }
    if (row.track_count != null) {
      if (!Number.isSafeInteger(row.track_count) || Number(row.track_count) < 0)
        return invalid();
      result.track_count = row.track_count as number;
    }
    if (row.has_subtitles != null) {
      if (typeof row.has_subtitles !== "boolean") return invalid();
      result.has_subtitles = row.has_subtitles as boolean;
    }
    if (row.subscribed != null) {
      if (typeof row.subscribed !== "boolean") return invalid();
      result.subscribed = row.subscribed as boolean;
    }
    if (row.feed_id != null) {
      if (!Number.isSafeInteger(row.feed_id) || Number(row.feed_id) < 1)
        return invalid();
      result.feed_id = row.feed_id as number;
    }
    const cover = cacheSafeResourceUrl(row.cover_image_url);
    if (cover) result.cover_image_url = cover;
    return result;
  });
}

/** Active backend only. Desktop local media is queried independently and never
 * serialized here, including its paths, availability and pending job records. */
export function webAudiobookLibraryResource(
  request: NavigationRequest,
  locale: string,
): CacheResource<Core[]> {
  return {
    domain: "navigation",
    representation: "web-audiobook-library-core-v2",
    id: "library",
    parameters: { locale },
    validate: (value): value is Core[] => {
      try {
        return JSON.stringify(project(value)) === JSON.stringify(value);
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) =>
          request("/api/content/audiobook/library?limit=200&offset=0", init),
        project,
      }),
  };
}
