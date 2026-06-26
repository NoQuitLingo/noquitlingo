/**
 * Dictionary API Endpoints
 *
 * Dictionary lookup functionality.
 */

import { apiGet, apiPost } from "../auth";

export interface DictionaryEntry {
  word: string;
  found: boolean;
  // Dictionary-specific fields
  [key: string]: any;
}

export interface DictionarySourceSummary {
  source_id: string;
  display_name: string;
  kind: "free" | "local" | "custom" | "internal";
  format: string;
  capabilities: string[];
  status: "ready" | "missing" | "error";
  entry_count?: number | null;
  artifact_version: number;
  license?: {
    name?: string | null;
    url?: string | null;
    redistributable: boolean;
  } | null;
}

export interface DictionarySourceListResponse {
  items: DictionarySourceSummary[];
}

export interface DictionaryLookupResponse {
  source_id: string;
  word: string;
  found: boolean;
  entry?: any | null;
  artifact_version?: number | null;
  source_record_hash?: string | null;
  payload_size_bytes?: number | null;
  coverage?: Record<string, unknown> | null;
}

export interface DictionaryMultiLookupResponse {
  word: string;
  found: boolean;
  results: DictionaryLookupResponse[];
}

export interface CombinedDictionaryResult {
  word: string;
  ldoce: DictionaryEntry | null;
  collins: DictionaryEntry | null;
  found: boolean;
}

export interface LocalDictionaryImportPlanRequest {
  roots?: string[] | null;
}

export interface LocalDictionaryImportPlanSource {
  source_id: string;
  display_name: string;
  root_path?: string;
  source_dir?: string;
  relative_dir?: string;
  mdx_path?: string;
  mdd_paths?: string[];
  sidecar_paths?: string[];
  mdx_size_bytes?: number;
  mdd_size_bytes?: number;
  sidecar_size_bytes?: number;
  total_size_bytes?: number;
  warnings?: string[];
  [key: string]: unknown;
}

export interface LocalDictionaryImportPlanResponse {
  roots?: string[];
  configured_roots?: string[];
  generated_at?: string;
  summary?: {
    source_count?: number;
    mdx_size_bytes?: number;
    mdd_size_bytes?: number;
    sidecar_size_bytes?: number;
    total_size_bytes?: number;
    source_with_multiple_mdds_count?: number;
    source_without_mdd_count?: number;
    [key: string]: unknown;
  };
  validation?: {
    passed?: boolean;
    issue_count?: number;
    warning_count?: number;
    warning_counts?: Record<string, number>;
    issues?: Array<Record<string, unknown>>;
    warnings?: Array<Record<string, unknown>>;
    [key: string]: unknown;
  };
  sources?: LocalDictionaryImportPlanSource[];
  [key: string]: unknown;
}

export interface LocalDictionaryImportCapabilitiesResponse {
  enabled: boolean;
  available: boolean;
  mode: "server-side";
  profile: string;
  reason_code: string;
  message: string;
  allowed_roots_configured: boolean;
  allowed_roots: string[];
  root_statuses: Array<{
    root: string;
    exists: boolean;
    is_dir: boolean;
  }>;
  can_scan_server_paths: boolean;
  can_build_runtime_artifacts: boolean;
  artifact_dir: string;
  output_root: string;
  work_dir: string;
  output_root_writable: boolean;
  work_dir_writable: boolean;
  max_concurrent_jobs: number;
}

export interface LocalDictionaryImportJobRequest extends LocalDictionaryImportPlanRequest {
  source_ids?: string[] | null;
  words?: string[] | null;
  limit?: number | null;
  max_sources?: number | null;
  resource_policy?: "skip" | "sidecar" | "mdd-under-limit" | "all";
  max_mdd_bytes?: number;
  write_registry?: boolean;
  output_root?: string | null;
  progress_every?: number | null;
}

export interface LocalDictionaryImportJobResponse {
  job_id: string;
  status:
    | "queued"
    | "running"
    | "cancelling"
    | "succeeded"
    | "completed_with_errors"
    | "failed"
    | "cancelled";
  created_at: string;
  started_at?: string | null;
  completed_at?: string | null;
  request: Record<string, unknown>;
  progress: {
    source_id?: string | null;
    entry_count: number;
    resource_count: number;
    import_error_count: number;
    elapsed_seconds: number;
    entries_per_second: number;
  };
  roots: string[];
  plan_report_path?: string | null;
  compile_report_path?: string | null;
  cancel_requested_at?: string | null;
  retry_of_job_id?: string | null;
  report?: Record<string, unknown> | null;
  error?: string | null;
}

/**
 * Dictionary API client
 */
export const dictionaryApi = {
  async listSources(): Promise<DictionarySourceListResponse> {
    return await apiGet("/api/dictionary/sources");
  },

  async lookupSource(
    sourceId: string,
    word: string,
  ): Promise<DictionaryLookupResponse> {
    return await apiGet(
      `/api/dictionary/sources/${encodeURIComponent(sourceId)}/lookup/${encodeURIComponent(word)}`,
    );
  },

  async lookupSources(
    word: string,
    sourceIds?: string[],
  ): Promise<DictionaryMultiLookupResponse> {
    const query =
      sourceIds && sourceIds.length > 0
        ? `?${sourceIds
            .map((sourceId) => `source_id=${encodeURIComponent(sourceId)}`)
            .join("&")}`
        : "";
    return await apiGet(
      `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${query}`,
    );
  },

  async planLocalImport(
    request: LocalDictionaryImportPlanRequest = {},
  ): Promise<LocalDictionaryImportPlanResponse> {
    return await apiPost("/api/dictionary/local-imports/plan", request);
  },

  async getLocalImportCapabilities(): Promise<LocalDictionaryImportCapabilitiesResponse> {
    return await apiGet("/api/dictionary/local-imports/capabilities");
  },

  async startLocalImportJob(
    request: LocalDictionaryImportJobRequest,
  ): Promise<LocalDictionaryImportJobResponse> {
    return await apiPost("/api/dictionary/local-imports/jobs", request);
  },

  async listLocalImportJobs(): Promise<LocalDictionaryImportJobResponse[]> {
    return await apiGet("/api/dictionary/local-imports/jobs");
  },

  async getLocalImportJob(
    jobId: string,
  ): Promise<LocalDictionaryImportJobResponse> {
    return await apiGet(
      `/api/dictionary/local-imports/jobs/${encodeURIComponent(jobId)}`,
    );
  },

  async cancelLocalImportJob(
    jobId: string,
  ): Promise<LocalDictionaryImportJobResponse> {
    return await apiPost(
      `/api/dictionary/local-imports/jobs/${encodeURIComponent(jobId)}/cancel`,
      {},
    );
  },

  async retryLocalImportJob(
    jobId: string,
  ): Promise<LocalDictionaryImportJobResponse> {
    return await apiPost(
      `/api/dictionary/local-imports/jobs/${encodeURIComponent(jobId)}/retry`,
      {},
    );
  },

  /**
   * Look up word in LDOCE dictionary
   */
  async lookupLdoce(word: string): Promise<DictionaryEntry | null> {
    try {
      return await apiGet(`/api/dictionary/ldoce/${encodeURIComponent(word)}`);
    } catch {
      return null;
    }
  },

  /**
   * Look up word in Collins dictionary
   */
  async lookupCollins(word: string): Promise<DictionaryEntry | null> {
    try {
      return await apiGet(
        `/api/dictionary/collins/${encodeURIComponent(word)}`,
      );
    } catch {
      return null;
    }
  },

  /**
   * Look up word in both dictionaries simultaneously
   */
  async lookupBoth(word: string): Promise<CombinedDictionaryResult> {
    const [ldoce, collins] = await Promise.all([
      this.lookupLdoce(word),
      this.lookupCollins(word),
    ]);

    return {
      word,
      ldoce,
      collins,
      found: !!(ldoce?.found || collins?.found),
    };
  },
};
