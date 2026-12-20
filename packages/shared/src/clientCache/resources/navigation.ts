import type {
  ContinueVisibility,
  SourceSummaryResponse,
  SourceSummaryPreviewItem,
} from "@lumoralingo/api";
import type { EpubNextChapterHandoff } from "../../utils/groupEpubContinueItems";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { CacheReadError } from "../errors";
import type { CacheResource } from "../types";

export type NavigationCollection =
  "reading" | "podcast" | "audiobook" | "visual-reading";
type ContentType = "epub" | "podcast" | "audiobook" | "comic" | "pdf";
export interface NavigationContinueItem {
  id: string;
  source_type: ContentType;
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline"
    | "visual_reading";
  title: string;
  path: string;
  subtitle?: string;
  chapter_title?: string | null;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  native_progress_label?: string | null;
  updated_at?: string | null;
  source_collection_id?: NavigationCollection;
  source_card_id?: string;
  playback_mode?: "single" | "playlist" | "channel" | null;
  playback_source_type?: "single" | "playlist" | "channel" | null;
  playback_source_id?: string | null;
  playback_source_name?: string | null;
  order_mode?: "ordered" | "shuffle" | null;
  playlist_id?: string | null;
  playlist_name?: string | null;
  next_episode_id?: number | null;
  next_episode_title?: string | null;
  next_chapter_handoff?: EpubNextChapterHandoff | null;
}
export interface NavigationContinueResponse {
  items: NavigationContinueItem[];
  /** Each book maps to the specific hide that a reopen can clear. */
  visibility?: ContinueVisibility;
}
export interface NavigationPreview extends SourceSummaryPreviewItem {
  canonical_id?: string | null;
  track_count?: number | null;
}
export interface NavigationSummary extends SourceSummaryResponse {
  collections: Record<
    NavigationCollection,
    { count: number; previews: NavigationPreview[] }
  >;
}

const collections: NavigationCollection[] = [
  "reading",
  "podcast",
  "audiobook",
  "visual-reading",
];
const contentTypes = ["epub", "podcast", "audiobook", "comic", "pdf"];
const modes = [
  "reading",
  "sentence_study",
  "podcast_normal",
  "podcast_intensive",
  "audiobook_casual",
  "audiobook_timeline",
  "visual_reading",
];
function invalid(): never {
  throw new CacheReadError("invalid-response");
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  return typeof value === "string" ? value : invalid();
}
function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : invalid();
}
function member<T extends string>(value: unknown, choices: readonly T[]): T {
  return typeof value === "string" && choices.includes(value as T)
    ? (value as T)
    : invalid();
}
function optionalStrings(
  from: Record<string, unknown>,
  to: Record<string, unknown>,
  keys: readonly string[],
) {
  for (const key of keys)
    if (from[key] !== undefined)
      to[key] = from[key] === null ? null : string(from[key]);
}
function optionalNumbers(
  from: Record<string, unknown>,
  to: Record<string, unknown>,
  keys: readonly string[],
) {
  for (const key of keys)
    if (from[key] !== undefined)
      to[key] = from[key] === null ? null : number(from[key]);
}

const MAX_URL_MEMO_ENTRIES = 512;
const MAX_URL_MEMO_LENGTH = 2048;
// A bounded lexical verdict memo, not content or authentication admission.
// Only already-admitted raw strings are retained; never persist or log them.
const admittedResourceUrls = new Set<string>();
let resourceUrlParser: typeof URL | undefined;

/** Stable public/backend resource URLs only; credentials/signatures never enter JSON storage. */
export function cacheSafeResourceUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const raw = string(value);
  try {
    const Parser = URL;
    if (resourceUrlParser !== Parser) {
      admittedResourceUrls.clear();
      resourceUrlParser = Parser;
    }
    const memoizable = raw.length <= MAX_URL_MEMO_LENGTH;
    if (memoizable && admittedResourceUrls.has(raw)) return raw;
    // The mobile URL implementation eagerly parses a supplied base even for
    // absolute URLs. Ambiguous scheme forms and relative URLs still need it.
    const url = new Parser(
      raw,
      /^https?:\/\//i.test(raw) ? undefined : "https://cache-resource.invalid",
    );
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      raw.startsWith("//")
    )
      return null;
    for (const key of url.searchParams.keys()) {
      if (
        /^(?:token|access[_-]?token|refresh[_-]?token|media[_-]?token|authorization|password|sig|signature|x-amz-.+|x-goog-.+)$/i.test(
          key,
        )
      )
        return null;
    }
    if (memoizable) {
      if (admittedResourceUrls.size >= MAX_URL_MEMO_ENTRIES) {
        const oldest = admittedResourceUrls.values().next().value;
        if (oldest !== undefined) admittedResourceUrls.delete(oldest);
      }
      admittedResourceUrls.add(raw);
    }
    return raw;
  } catch {
    return null;
  }
}

export function projectNavigationSummary(value: unknown): NavigationSummary {
  const input = record(value);
  const groups = record(input.collections);
  const result = {
    schema_version: string(input.schema_version),
    collections: {},
  } as NavigationSummary;
  for (const id of collections) {
    const group = record(groups[id]);
    const count = number(group.count);
    if (!Number.isInteger(count) || count < 0 || !Array.isArray(group.previews))
      invalid();
    const previews = group.previews.map((value) => {
      const item = record(value);
      const output: Record<string, unknown> = {
        id: string(item.id),
        source_type: member(item.source_type, contentTypes),
        item_id: string(item.item_id),
        title: string(item.title),
      };
      optionalStrings(item, output, [
        "subtitle",
        "summary",
        "stat",
        "canonical_id",
        "problem_label",
      ]);
      optionalNumbers(item, output, ["track_count"]);
      for (const key of ["cover_url", "thumbnail_url"])
        if (item[key] !== undefined)
          output[key] = cacheSafeResourceUrl(item[key]);
      if (item.is_problem !== undefined) {
        if (typeof item.is_problem !== "boolean") invalid();
        output.is_problem = item.is_problem;
      }
      // Raw index/provider error details are deliberately not part of a durable card.
      return output as unknown as NavigationPreview;
    });
    result.collections[id] = { count, previews };
  }
  return result;
}

function projectContinueVisibility(value: unknown) {
  const input = record(value);
  const revision = number(input.revision);
  if (!Number.isSafeInteger(revision) || revision < 0) invalid();
  const hidden: Record<string, string> = {};
  for (const [bookId, operation] of Object.entries(record(input.hidden))) {
    const hideId = string(operation);
    if (!/^epub:[^:\s]+$/.test(bookId) || !hideId) invalid();
    hidden[bookId] = hideId;
  }
  return { revision, hidden };
}

export function projectNavigationContinue(
  value: unknown,
): NavigationContinueResponse {
  const input = record(value);
  if (!Array.isArray(input.items)) invalid();
  return {
    ...(input.visibility !== undefined && {
      visibility: projectContinueVisibility(input.visibility),
    }),
    items: input.items.map((value) => {
      const item = record(value);
      const path = string(item.path);
      if (
        !path.startsWith("/") ||
        path.startsWith("//") ||
        path.includes("\\") ||
        /[\u0000-\u001f]/.test(path) ||
        cacheSafeResourceUrl(path) !== path
      )
        invalid();
      const output: Record<string, unknown> = {
        id: string(item.id),
        source_type: member(item.source_type, contentTypes),
        content_id: string(item.content_id),
        mode: member(item.mode, modes),
        title: string(item.title),
        path,
      };
      optionalStrings(item, output, [
        "source_id",
        "subtitle",
        "chapter_title",
        "native_progress_label",
        "updated_at",
        "source_card_id",
        "playback_source_id",
        "playback_source_name",
        "playlist_id",
        "playlist_name",
        "next_episode_title",
      ]);
      optionalNumbers(item, output, ["progress_percent", "next_episode_id"]);
      if (item.cover_image_url !== undefined)
        output.cover_image_url = cacheSafeResourceUrl(item.cover_image_url);
      if (item.source_collection_id !== undefined)
        output.source_collection_id = member(
          item.source_collection_id,
          collections,
        );
      for (const key of ["playback_mode", "playback_source_type"])
        if (item[key] !== undefined)
          output[key] =
            item[key] === null
              ? null
              : member(item[key], ["single", "playlist", "channel"]);
      if (item.order_mode !== undefined)
        output.order_mode =
          item.order_mode === null
            ? null
            : member(item.order_mode, ["ordered", "shuffle"]);
      if (item.next_chapter_handoff === null)
        output.next_chapter_handoff = null;
      else if (item.next_chapter_handoff !== undefined) {
        const handoff = record(item.next_chapter_handoff);
        const projected: Record<string, unknown> = {
          kind: member(handoff.kind, ["completed_to_next"]),
          completed_source_id: string(handoff.completed_source_id),
          completed_unit_index: number(handoff.completed_unit_index),
          completed_subtitle: string(handoff.completed_subtitle),
        };
        optionalStrings(handoff, projected, ["completed_chapter_title"]);
        output.next_chapter_handoff = projected;
      }
      return output as unknown as NavigationContinueItem;
    }),
  };
}

function validateProjection<T>(project: (value: unknown) => T) {
  return (value: unknown): value is T => {
    try {
      return JSON.stringify(project(value)) === JSON.stringify(value);
    } catch {
      return false;
    }
  };
}
export type NavigationRequest = (
  path: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<Response>;

export function navigationSummaryResource(
  request: NavigationRequest,
  options: {
    collection?: NavigationCollection;
    previewLimit?: number;
    locale: string;
  },
): CacheResource<NavigationSummary> {
  const params = new URLSearchParams();
  if (options.collection) params.set("collection", options.collection);
  if (options.previewLimit !== undefined)
    params.set("preview_limit", String(options.previewLimit));
  const query = params.toString();
  const suffix = query ? `?${query}` : "";
  return {
    domain: "navigation",
    representation: "source-summary-v1",
    diagnosticFamily: "home-summary",
    id: "source-summary",
    parameters: {
      collection: options.collection ?? null,
      previewLimit: options.previewLimit ?? 3,
    },
    validate: validateProjection(projectNavigationSummary),
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) =>
          request(`/api/content/source-summary${suffix}`, init),
        project: projectNavigationSummary,
      }),
  };
}

export function navigationContinueResource(
  request: NavigationRequest,
  options: { includeDeviceLocal?: boolean; locale: string },
): CacheResource<NavigationContinueResponse> {
  const params = new URLSearchParams({ limit: "20" });
  if (options.includeDeviceLocal) params.set("include_device_local", "true");
  return {
    domain: "user-state-preview",
    representation: "navigation-continue-v1",
    diagnosticFamily: "continue",
    id: "continue",
    parameters: {
      limit: 20,
      includeDeviceLocal: options.includeDeviceLocal ?? false,
    },
    validate: validateProjection(projectNavigationContinue),
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) =>
          request(`/api/content/continue?${params.toString()}`, init),
        project: projectNavigationContinue,
      }),
  };
}
