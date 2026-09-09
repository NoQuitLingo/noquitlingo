import type {
  AudiobookLibraryItem,
  ContentProgressResponse,
} from "@lumoralingo/api";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { CacheReadError } from "../errors";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const integer = (value: unknown): number =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : invalid();
const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const timestamp = (value: unknown): string | null =>
  value == null
    ? null
    : typeof value === "string" && Number.isFinite(Date.parse(value))
      ? value
      : invalid();
const rows = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : invalid();

function catalogResource<T>(
  request: NavigationRequest,
  locale: string,
  kind: string,
  path: string,
  project: (value: unknown) => T,
  state = false,
): CacheResource<T> {
  return {
    domain: state ? "user-state-preview" : "navigation",
    denialDomains: ["navigation", "user-state-preview"],
    representation: `${kind}-v1`,
    id: "library",
    parameters: { locale },
    validate: (value): value is T => {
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
        request: (init) => request(path, init),
        project,
      }),
  };
}

/** These dedicated routes have richer cards than the source shelf projection.
 * Keep their original endpoints, but share the same scope, limits and storage. */
export function audiobookLibraryResource(
  request: NavigationRequest,
  locale: string,
) {
  return catalogResource(
    request,
    locale,
    "audiobook-library-core",
    "/api/content/audiobook/",
    (value): AudiobookLibraryItem[] =>
      rows(value).map((entry) => {
        const row = object(entry);
        const result: AudiobookLibraryItem = {
          id: text(row.id),
          title: text(row.title),
        };
        for (const key of ["author", "canonical_id"] as const)
          if (row[key] != null) result[key] = text(row[key]);
        if (row.has_subtitles != null)
          result.has_subtitles = boolean(row.has_subtitles);
        if (row.track_count != null)
          result.track_count = integer(row.track_count);
        return result;
      }),
  );
}

export interface CachedComicLibraryItem {
  id: string;
  source_id: string;
  title: string;
  format?: string;
  page_count: number;
  thumbnail_url?: string;
  metadata: { problem_reason?: string; problem_label?: string };
}
export interface CachedComicLibraryState {
  id: string;
  source_id: string;
  progress: ContentProgressResponse | null;
}
const comicIdentity = (row: Record<string, unknown>) => {
  const id = text(row.id);
  const source_id = text(row.source_id);
  if (!id || source_id !== `comic:${id}:0`) invalid();
  return { id, source_id };
};

export function comicLibraryResource(
  request: NavigationRequest,
  locale: string,
) {
  return catalogResource(
    request,
    locale,
    "comic-library-core",
    "/api/content/catalog/comic",
    (value) => ({
      items: rows(object(value).items).map((entry): CachedComicLibraryItem => {
        const row = object(entry);
        const metadata = row.metadata == null ? {} : object(row.metadata);
        const result: CachedComicLibraryItem = {
          ...comicIdentity(row),
          title: text(row.title),
          page_count: integer(row.page_count),
          metadata: {},
        };
        if (row.format != null) result.format = text(row.format);
        const thumbnail = cacheSafeResourceUrl(row.thumbnail_url);
        if (thumbnail) result.thumbnail_url = thumbnail;
        if (
          [
            "missing_file",
            "no_readable_pages",
            "unsupported_format",
            "unreadable_archive",
          ].includes(String(metadata.problem_reason))
        )
          result.metadata.problem_reason = String(metadata.problem_reason);
        else if (
          (typeof metadata.error === "string" && metadata.error.trim()) ||
          (typeof metadata.problem_label === "string" &&
            metadata.problem_label.trim()) ||
          row.card_state === "unreadable"
        )
          // Existing cards use presence of this field for their translated generic
          // reason. Never persist a converter/provider message or a local path.
          result.metadata.problem_label = "unreadable";
        return result;
      }),
    }),
  );
}

/** Short-lived display hints, never an authoritative reader resume/save cursor.
 * The catalog already batches progress, so do not fan out one GET per book. */
export function comicLibraryStateResource(
  request: NavigationRequest,
  locale: string,
) {
  return catalogResource(
    request,
    locale,
    "comic-library-state",
    "/api/content/catalog/comic",
    (value) => ({
      items: rows(object(value).items).map((entry): CachedComicLibraryState => {
        const row = object(entry);
        const identity = comicIdentity(row);
        if (row.progress == null) return { ...identity, progress: null };
        const progress = object(row.progress);
        if (
          progress.source_id !== identity.source_id ||
          progress.source_type !== "comic"
        )
          invalid();
        const anchor = progress.anchor == null ? null : object(progress.anchor);
        if (anchor && anchor.kind !== "page") invalid();
        return {
          ...identity,
          progress: {
            source_id: identity.source_id,
            source_type: "comic",
            anchor: anchor
              ? { kind: "page", index: integer(anchor.index) }
              : null,
            is_completed: boolean(progress.is_completed),
            updated_at: timestamp(progress.updated_at),
            completed_at: timestamp(progress.completed_at),
          },
        };
      }),
    }),
    true,
  );
}
