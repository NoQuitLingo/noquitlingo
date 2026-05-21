import { apiDelete, apiGet, apiPost } from "../auth";

export type SourceType = "reading" | "podcast" | "audiobook" | "visual-reading";
export type ModeCapability = "native" | "derivable" | "unsupported";

export interface SourceDiscoverItem {
  source_id: string;
  source_type: SourceType;
  title: string;
  cover_url?: string | null;
  summary?: string | null;
  supports: string[];
}

export interface SourceDiscoverDetail extends SourceDiscoverItem {
  detail_json: Record<string, unknown>;
}

export interface SourceSubscriptionItem {
  subscription_id: number;
  source_id: string;
  source_type: SourceType;
  title: string;
  cover_url?: string | null;
  summary?: string | null;
  supports: string[];
}

export interface CoverResource {
  thumbnail_url?: string | null;
  image_url?: string | null;
  version?: string | null;
}

export interface SourceShelfItem {
  item_db_id: number;
  item_id: string;
  title: string;
  cover_url?: string | null;
  cover?: CoverResource | null;
  summary?: string | null;
  item_type: string;
  published_at?: string | null;
  updated_at?: string;
  mode_capabilities: Record<string, ModeCapability>;
  resources?: {
    native?: Array<{
      resource_id: string;
      kind: string;
      mime?: string | null;
      size_bytes?: number | null;
      checksum?: string | null;
      download_url?: string | null;
    }>;
  };
}

export interface SourceOpenResponse {
  path: string;
  query?: Record<string, string>;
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
  source_type: "epub" | "podcast" | "audiobook" | "comic";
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

export interface SourceSummaryCollection {
  count: number;
  previews: SourceSummaryPreviewItem[];
}

export interface SourceSummaryResponse {
  schema_version: string;
  collections: Record<SourceSummaryCollectionId, SourceSummaryCollection>;
}

export const sourcesApi = {
  async discoverSources(query?: string, limit = 20) {
    const params = new URLSearchParams();
    if (query && query.trim()) params.set("q", query.trim());
    params.set("limit", String(limit));
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return apiGet(`/api/discover/sources${suffix}`) as Promise<{
      schema_version: string;
      items: SourceDiscoverItem[];
    }>;
  },

  async getDiscoverSourceDetail(sourceId: string) {
    const encodedSourceId = encodeURIComponent(sourceId);
    return apiGet(`/api/discover/sources/${encodedSourceId}`) as Promise<{
      schema_version: string;
      source: SourceDiscoverDetail;
    }>;
  },

  async createSubscription(sourceId: string) {
    return apiPost("/api/subscriptions", {
      source_id: sourceId,
    }) as Promise<{
      schema_version: string;
      subscription: {
        subscription_id: number;
      };
    }>;
  },

  async listSubscriptions() {
    return apiGet("/api/subscriptions") as Promise<{
      schema_version: string;
      items: SourceSubscriptionItem[];
    }>;
  },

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

  async deleteSubscription(subscriptionId: number) {
    return apiDelete(`/api/subscriptions/${subscriptionId}`) as Promise<{
      success: boolean;
    }>;
  },

  async refreshShelf(subscriptionId: number) {
    return apiPost(
      `/api/subscriptions/${subscriptionId}/refresh`,
      {},
    ) as Promise<{
      success: boolean;
      changed: number;
    }>;
  },

  async getShelf(subscriptionId: number, options?: { includeCover?: boolean }) {
    const query =
      options?.includeCover === true
        ? "?include_cover=true"
        : options?.includeCover === false
          ? "?include_cover=false"
          : "";
    return apiGet(
      `/api/subscriptions/${subscriptionId}/shelf${query}`,
    ) as Promise<{
      schema_version: string;
      items: SourceShelfItem[];
    }>;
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
