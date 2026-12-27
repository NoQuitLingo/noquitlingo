import type {
  LocalSourceLibrarySource,
  LocalSourceLibraryCollection,
  LibraryCollectionAIStatus,
  SourceShelfItem,
  SourceType,
} from "@noquitlingo/api";
import { CacheReadError } from "../errors";
import { projectSourceOpenTarget } from "../../utils/sourceOpenTarget";
import { fetchConditionalCacheJson } from "../conditionalJson";
import type { CacheResource } from "../types";
import { cacheSafeResourceUrl, type NavigationRequest } from "./navigation";

export interface CachedSourceLibraryPage {
  offset: number;
  source: LocalSourceLibrarySource | null;
}
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const integer = (value: unknown): number =>
  Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : invalid();
const optionalText = (value: unknown): string | undefined =>
  value == null ? undefined : text(value);

/** Shelf core and revision-bound navigation. Provider errors, arbitrary resources,
 * AI jobs and learning authority remain with their live endpoint owners. */
export function projectSourceShelfItem(value: unknown): SourceShelfItem {
  const row = record(value);
  const capabilities = record(row.mode_capabilities);
  const result: SourceShelfItem = {
    item_db_id: integer(row.item_db_id),
    item_id: text(row.item_id),
    title: text(row.title),
    item_type: text(row.item_type),
    mode_capabilities: {},
  };
  for (const [mode, capability] of Object.entries(capabilities)) {
    if (!["native", "derivable", "unsupported"].includes(String(capability)))
      invalid();
    if (mode.length > 64 || mode === "__proto__" || mode === "constructor")
      invalid();
    result.mode_capabilities[mode] = capability as
      "native" | "derivable" | "unsupported";
  }
  if (row.content_revision != null)
    result.content_revision = text(row.content_revision);
  if (row.open_targets != null) {
    result.open_targets = {};
    for (const [mode, value] of Object.entries(record(row.open_targets))) {
      const target = projectSourceOpenTarget(value, mode);
      if (
        target?.document_revision &&
        target.document_revision === result.content_revision &&
        target.canonical_source_id === result.item_id
      )
        result.open_targets[mode] = target;
    }
  }
  for (const name of [
    "summary",
    "source_format",
    "published_at",
    "updated_at",
  ] as const) {
    const value = optionalText(row[name]);
    if (value !== undefined) result[name] = value;
  }
  if (row.indexed_units != null)
    result.indexed_units = integer(row.indexed_units);
  // This is only observed content availability, not a resumable job record.
  // Preserve blocking states so an old shelf never enables unsupported actions.
  if (row.index_status != null) {
    const status = text(row.index_status);
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(status)) invalid();
    result.index_status = status;
  }
  // Legacy shelf consumers recognize DRM through this field. Retain only the
  // fixed machine marker, never the converter/provider message or local path.
  if (
    typeof row.index_error === "string" &&
    /\bdrm(?:error)?\b/i.test(row.index_error)
  )
    result.index_error = "drm";
  const cover = cacheSafeResourceUrl(row.cover_url);
  if (cover) result.cover_url = cover;
  if (row.cover != null) {
    const source = record(row.cover);
    result.cover = {
      thumbnail_url: cacheSafeResourceUrl(source.thumbnail_url),
      image_url: cacheSafeResourceUrl(source.image_url),
      version: optionalText(source.version) ?? null,
    };
  }
  if (row.library_folder != null) {
    const folder = record(row.library_folder);
    result.library_folder = {};
    for (const name of ["root_kind", "folder_key", "rel_path"] as const) {
      const value = optionalText(folder[name]);
      if (value !== undefined) result.library_folder[name] = value;
    }
    if (folder.parent_dirs != null) {
      if (!Array.isArray(folder.parent_dirs)) invalid();
      result.library_folder.parent_dirs = (folder.parent_dirs as unknown[]).map(
        text,
      );
    }
  }
  return result;
}

function projectSource(value: unknown): LocalSourceLibrarySource {
  const row = record(value);
  const sourceType = text(row.source_type);
  if (
    !["reading", "podcast", "audiobook", "visual-reading", "pdf"].includes(
      sourceType,
    ) ||
    !Array.isArray(row.items)
  )
    invalid();
  const result: LocalSourceLibrarySource = {
    source_db_id: integer(row.source_db_id),
    source_id: text(row.source_id),
    source_type: sourceType as SourceType,
    title: text(row.title),
    items: (row.items as unknown[]).map(projectSourceShelfItem),
  };
  const summary = optionalText(row.summary);
  if (summary !== undefined) result.summary = summary;
  const cover = cacheSafeResourceUrl(row.cover_url);
  if (cover) result.cover_url = cover;
  for (const name of ["item_count", "items_limit", "items_offset"] as const)
    if (row[name] != null) result[name] = integer(row[name]);
  if (row.has_more_items != null) {
    if (typeof row.has_more_items !== "boolean") invalid();
    result.has_more_items = row.has_more_items as boolean;
  }
  return result;
}

const builtinSources = new Set([
  "builtin:reading:local",
  "builtin:podcast:local",
  "builtin:visual-reading:local",
  "builtin:audiobook:local",
]);
function projectCollection(value: unknown): LocalSourceLibraryCollection {
  const row = record(value);
  const rules = record(row.match_rules);
  if (typeof row.pinned_home !== "boolean") invalid();
  const result: LocalSourceLibraryCollection = {
    collection_db_id: integer(row.collection_db_id),
    collection_key: text(row.collection_key),
    title: text(row.title),
    item_count: integer(row.item_count),
    origin: text(row.origin),
    pinned_home: row.pinned_home as boolean,
    match_rules: {},
  };
  const summary = optionalText(row.summary);
  if (summary !== undefined) result.summary = summary;
  if (row.home_sort_order != null) {
    if (!Number.isSafeInteger(row.home_sort_order)) invalid();
    result.home_sort_order = row.home_sort_order as number;
  }
  for (const name of ["folder_keys", "folder_prefixes", "item_ids"] as const) {
    if (rules[name] == null) continue;
    if (!Array.isArray(rules[name])) invalid();
    result.match_rules[name] = (rules[name] as unknown[]).map(text);
  }
  return result;
}

/** A directory never restores book bodies/pages or pending provider jobs. */
export interface CachedSourceLibraryDirectory {
  sources: LocalSourceLibrarySource[];
}
export function sourceLibraryDirectoryResource(
  request: NavigationRequest,
  locale: string,
): CacheResource<CachedSourceLibraryDirectory> {
  const project = (value: unknown): CachedSourceLibraryDirectory => {
    const response = record(value);
    if (!Array.isArray(response.sources)) invalid();
    return {
      sources: (response.sources as unknown[])
        .filter((value) => builtinSources.has(text(record(value).source_id)))
        .map((value) => {
          const row = record(value);
          const source = projectSource({
            ...row,
            items: [],
            items_limit: 0,
            items_offset: 0,
          });
          if (row.library_collections != null) {
            if (!Array.isArray(row.library_collections)) invalid();
            source.library_collections = (
              row.library_collections as unknown[]
            ).map(projectCollection);
          }
          return source;
        }),
    };
  };
  return {
    domain: "navigation",
    denialDomains: ["navigation", "user-state-preview"],
    representation: "source-library-directory-v1",
    diagnosticFamily: "library-directory",
    id: "builtin",
    parameters: { locale },
    validate: (value): value is CachedSourceLibraryDirectory => {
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
          request(
            "/api/content/local-source-library?items_limit=0&include_collections=true",
            init,
          ),
        project,
      }),
  };
}

export interface CachedSourceLibraryState {
  sources: {
    source_id: string;
    classification_status: Pick<
      LibraryCollectionAIStatus,
      "status" | "pending_item_count"
    > | null;
  }[];
}
/** Only a short-lived UI hint, never the job, preview/apply payload or authority.
 * Entering the organizer still loads/validates its current state on the server. */
export function sourceLibraryStateResource(
  request: NavigationRequest,
): CacheResource<CachedSourceLibraryState> {
  const project = (value: unknown): CachedSourceLibraryState => {
    const response = record(value);
    if (!Array.isArray(response.sources)) invalid();
    return {
      sources: (response.sources as unknown[])
        .filter((value) => builtinSources.has(text(record(value).source_id)))
        .map((value) => {
          const row = record(value);
          const state =
            row.classification_status == null
              ? null
              : record(row.classification_status);
          return {
            source_id: text(row.source_id),
            // Do not restore a "running" badge or revive a job from disk.
            classification_status:
              state &&
              ["awaiting_manual", "completed"].includes(String(state.status))
                ? {
                    status: text(state.status),
                    pending_item_count: integer(state.pending_item_count),
                  }
                : null,
          };
        }),
    };
  };
  return {
    domain: "user-state-preview",
    denialDomains: ["navigation", "user-state-preview"],
    representation: "source-library-state-v1",
    diagnosticFamily: "library-state",
    id: "builtin",
    validate: (value): value is CachedSourceLibraryState => {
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
          request(
            "/api/content/local-source-library?items_limit=0&include_collections=true",
            init,
          ),
        project,
      }),
  };
}

export function sourceLibraryPageResource(
  request: NavigationRequest,
  options: {
    sourceId: string;
    pageSize: number;
    offset: number;
    index: number;
    revision?: number;
    locale: string;
    collectionKey?: string;
    searchQuery?: string;
    itemId?: string;
  },
): CacheResource<CachedSourceLibraryPage> {
  const {
    sourceId,
    pageSize,
    offset,
    index,
    revision,
    locale,
    collectionKey,
    searchQuery,
    itemId,
  } = options;
  if (
    !sourceId ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    (index === 0 && offset >= pageSize)
  )
    invalid();
  const project = (value: unknown): CachedSourceLibraryPage => {
    const response = record(value);
    if (!Array.isArray(response.sources)) invalid();
    const sources = response.sources as unknown[];
    const source = sources.find(
      (value) => record(value).source_id === sourceId,
    );
    const result = source ? projectSource(source) : null;
    if (
      result &&
      (result.items.length > pageSize ||
        (result.items_offset != null && result.items_offset !== offset))
    )
      invalid();
    return { offset, source: result };
  };
  const params = new URLSearchParams({
    source_id: sourceId,
    items_limit: String(pageSize),
    items_offset: String(offset),
    // The backend resolves collection membership from this metadata. Disabling
    // it for a filtered query would make every requested collection look absent.
    include_collections: String(Boolean(collectionKey)),
  });
  if (collectionKey) params.set("collection_key", collectionKey);
  if (searchQuery) params.set("search_query", searchQuery);
  if (itemId) params.set("item_id", itemId);
  return {
    domain: "navigation",
    denialDomains: ["navigation", "user-state-preview"],
    representation: "source-library-page-v1",
    diagnosticFamily: "library-page",
    id: sourceId,
    parameters: {
      pageSize,
      locale,
      collectionKey: collectionKey ?? null,
      searchQuery: searchQuery ?? null,
      ...(itemId ? { itemId } : {}),
      // A short transport batch can continue inside the nominal page. It must
      // not alias either the head or another continuation with the same index.
      ...(offset % pageSize !== 0 ? { continuationOffset: offset } : {}),
    },
    // Partial continuations are never heads. Without their own head-family
    // fence they stay disposable/online; SQL owns the accumulated catalog.
    page: {
      index: offset > 0 ? Math.max(1, index) : index,
      ...(revision === undefined ? {} : { revision }),
    },
    validate: (value): value is CachedSourceLibraryPage => {
      try {
        const page = record(value);
        if (page.offset !== offset) return false;
        const projected = project({
          sources: page.source == null ? [] : [page.source],
        });
        return JSON.stringify(projected) === JSON.stringify(value);
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        request: (init) =>
          request(`/api/content/local-source-library?${params}`, init),
        project,
      }),
  };
}
