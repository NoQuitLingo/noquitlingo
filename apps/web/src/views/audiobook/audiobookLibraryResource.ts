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
>;
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
function project(value: unknown): Core[] {
  if (!Array.isArray(value)) return invalid();
  return value.map((value) => {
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
        row.transcript_status === "completed" ? "completed" : "none",
    };
    for (const field of ["author", "canonical_id"] as const) {
      if (row[field] != null) {
        if (typeof row[field] !== "string") return invalid();
        result[field] = row[field] as string;
      }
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
    representation: "web-audiobook-library-core-v1",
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
        request: (init) => request("/api/content/audiobook/", init),
        project,
      }),
  };
}
