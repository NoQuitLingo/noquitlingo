import type { components } from "../schema";
import { apiDelete, apiGet, apiPost } from "../auth";

export type SourceType = "reading" | "podcast" | "audiobook" | "visual-reading" | "pdf";
export type ModeCapability = "native" | "derivable" | "unsupported";

export interface CoverResource {
  thumbnail_url?: string | null;
  image_url?: string | null;
  version?: string | null;
}

export interface LibraryFolderMetadata {
  root_kind?: string | null;
  folder_key?: string | null;
  rel_path?: string | null;
  parent_dirs?: string[];
}

export interface LibraryCollectionMatchRules {
  folder_keys?: string[];
  folder_prefixes?: string[];
  item_ids?: string[];
}

export interface LibraryCollectionAIStatus {
  status: string;
  pending_item_count: number;
  model?: string | null;
  last_error?: string | null;
  updated_at?: string | null;
}

export type LibraryCollectionAIApplyRequest =
  components["schemas"]["LibraryCollectionAIApplyRequest"];
export type LibraryCollectionAIApplyResponse =
  components["schemas"]["LibraryCollectionAIApplyResponse"];
export type LibraryCollectionAIBook =
  components["schemas"]["LibraryCollectionAIBook"];
export type LibraryCollectionAIPendingApplyRequest =
  components["schemas"]["LibraryCollectionAIPendingApplyRequest"];
export type LibraryCollectionAIPendingPreviewRequest =
  components["schemas"]["LibraryCollectionAIPendingPreviewRequest"];
export type LibraryCollectionAIPendingPreviewResponse =
  components["schemas"]["LibraryCollectionAIPendingPreviewResponse"];
export type LibraryCollectionAIPreviewQuality =
  components["schemas"]["LibraryCollectionAIPreviewQuality"];
export type LibraryCollectionAIPreviewRequest =
  components["schemas"]["LibraryCollectionAIPreviewRequest"];
export type LibraryCollectionAIPreviewResponse =
  components["schemas"]["LibraryCollectionAIPreviewResponse"];

export interface LocalSourceLibraryCollection {
  collection_db_id: number;
  collection_key: string;
  title: string;
  summary?: string | null;
  item_count: number;
  origin: "llm" | "fallback" | "manual" | string;
  pinned_home: boolean;
  home_sort_order?: number | null;
  match_rules: LibraryCollectionMatchRules;
}

export interface SourceOpenResponse {
  path: string;
  query?: Record<string, string>;
}

export interface ContentIndexStatusResponse {
  schema_version: string;
  scope: string;
  status: "idle" | "running" | "failed" | string;
  rerun_requested: boolean;
  generation: number;
  started_at?: string | null;
  completed_at?: string | null;
  last_error?: string | null;
  stats: Record<string, unknown>;
}

export interface ContentIndexRefreshResponse {
  schema_version: string;
  scope: string;
  scopes: string[];
  wait: boolean;
  results: Record<string, unknown>;
}

export interface SourceDownloadItem {
  download_id: number;
  source_id: string;
  item_db_id: number;
  item_id: string;
  title: string;
  mode?: string | null;
  storage_backend: string;
  local_path?: string | null;
  status: string;
  progress_bytes: number;
  total_bytes?: number | null;
  last_error?: string | null;
  created_at?: string;
  updated_at?: string;
}

export type SourceSummaryCollectionId =
  | "reading"
  | "podcast"
  | "audiobook"
  | "visual-reading";

export interface SourceSummaryPreviewItem {
  id: string;
  source_type: "epub" | "podcast" | "audiobook" | "comic" | "pdf";
  item_id: string;
  title: string;
  subtitle?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  summary?: string | null;
  stat?: string | null;
  is_problem?: boolean;
  problem_label?: string | null;
  problem_detail?: string | null;
}

export interface SourceShelfItem {
  item_db_id: number;
  item_id: string;
  title: string;
  item_type: string;
  cover_url?: string | null;
  cover?: CoverResource | null;
  summary?: string | null;
  mode_capabilities: Record<string, ModeCapability>;
  resources?: Record<string, unknown> | null;
  library_folder?: LibraryFolderMetadata | null;
  index_status?: string | null;
  index_error?: string | null;
  indexed_units?: number | null;
  source_format?: string | null;
  published_at?: string | null;
  updated_at?: string | null;
}

export interface LocalSourceLibrarySource {
  source_db_id: number;
  source_id: string;
  source_type: SourceType;
  title: string;
  summary?: string | null;
  cover_url?: string | null;
  library_collections?: LocalSourceLibraryCollection[];
  classification_status?: LibraryCollectionAIStatus | null;
  items: SourceShelfItem[];
  item_count?: number;
  items_limit?: number | null;
  items_offset?: number;
  has_more_items?: boolean;
}

export interface SourceSummaryCollection {
  count: number;
  previews: SourceSummaryPreviewItem[];
}

export interface SourceSummaryResponse {
  schema_version: string;
  collections: Record<SourceSummaryCollectionId, SourceSummaryCollection>;
}

export const sourcesApi = {
  async getSourceSummary(options?: {
    collection?: SourceSummaryCollectionId;
    previewLimit?: number;
  }) {
    const params = new URLSearchParams();
    if (options?.collection) params.set("collection", options.collection);
    if (typeof options?.previewLimit === "number") {
      params.set("preview_limit", String(options.previewLimit));
    }
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return apiGet(`/api/content/source-summary${suffix}`) as Promise<SourceSummaryResponse>;
  },

  async getLocalSourceLibrary(options?: {
    sourceId?: string | null;
    collectionKey?: string | null;
    searchQuery?: string | null;
    itemsLimit?: number;
    itemsOffset?: number;
  }) {
    const params = new URLSearchParams();
    if (options?.sourceId) params.set("source_id", options.sourceId);
    if (options?.collectionKey) params.set("collection_key", options.collectionKey);
    if (options?.searchQuery) params.set("search_query", options.searchQuery);
    if (typeof options?.itemsLimit === "number") {
      params.set("items_limit", String(options.itemsLimit));
    }
    if (typeof options?.itemsOffset === "number") {
      params.set("items_offset", String(options.itemsOffset));
    }
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return apiGet(`/api/content/local-source-library${suffix}`) as Promise<{
      schema_version: string;
      sources: LocalSourceLibrarySource[];
    }>;
  },

  async previewLibraryCollectionAI(
    payload: LibraryCollectionAIPreviewRequest,
    signal?: AbortSignal,
  ) {
    return apiPost(
      "/api/content/library-collections/ai/preview",
      payload,
      signal ? { signal } : undefined,
    ) as Promise<LibraryCollectionAIPreviewResponse>;
  },

  async applyLibraryCollectionAI(
    payload: LibraryCollectionAIApplyRequest,
    signal?: AbortSignal,
  ) {
    return apiPost(
      "/api/content/library-collections/ai/apply",
      payload,
      signal ? { signal } : undefined,
    ) as Promise<LibraryCollectionAIApplyResponse>;
  },

  async previewPendingLibraryCollectionAI(
    payload: LibraryCollectionAIPendingPreviewRequest,
    signal?: AbortSignal,
  ) {
    return apiPost(
      "/api/content/library-collections/ai/pending/preview",
      payload,
      signal ? { signal } : undefined,
    ) as Promise<LibraryCollectionAIPendingPreviewResponse>;
  },

  async applyPendingLibraryCollectionAI(
    payload: LibraryCollectionAIPendingApplyRequest,
    signal?: AbortSignal,
  ) {
    return apiPost(
      "/api/content/library-collections/ai/pending/apply",
      payload,
      signal ? { signal } : undefined,
    ) as Promise<LibraryCollectionAIApplyResponse>;
  },

  async getContentIndexStatus(options?: { scope?: string }) {
    const params = new URLSearchParams();
    params.set("scope", options?.scope ?? "reading");
    return apiGet(
      `/api/content/index/status?${params.toString()}`,
    ) as Promise<ContentIndexStatusResponse>;
  },

  async refreshContentIndex(options?: { scope?: string; wait?: boolean }) {
    const params = new URLSearchParams();
    params.set("scope", options?.scope ?? "reading");
    params.set("wait", String(options?.wait ?? false));
    return apiPost(
      `/api/content/index/refresh?${params.toString()}`,
      {},
    ) as Promise<ContentIndexRefreshResponse>;
  },

  async openItem(itemDbId: number, mode: string) {
    return apiPost(`/api/shelf/items/${itemDbId}/open`, {
      mode,
    }) as Promise<SourceOpenResponse>;
  },

  async startDownload(itemDbId: number, mode?: string) {
    const query = new URLSearchParams();
    const normalizedMode = mode?.trim();
    if (
      normalizedMode &&
      normalizedMode !== "undefined" &&
      normalizedMode !== "null"
    ) {
      query.set("mode", normalizedMode);
    }
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return apiPost(
      `/api/shelf/items/${itemDbId}/download${suffix}`,
      {},
    ) as Promise<{
      schema_version: string;
      download: SourceDownloadItem;
    }>;
  },

  async listDownloads() {
    return apiGet("/api/downloads") as Promise<{
      schema_version: string;
      items: SourceDownloadItem[];
    }>;
  },

  async verifyDownload(downloadId: number, strict = false) {
    return apiPost(
      `/api/downloads/${downloadId}/verify${strict ? "?strict=true" : ""}`,
      {},
    ) as Promise<{
      schema_version: string;
      download_id: number;
      status: string;
      message: string;
    }>;
  },

  async deleteDownload(downloadId: number) {
    return apiDelete(`/api/downloads/${downloadId}`) as Promise<{
      success: boolean;
    }>;
  },
};
