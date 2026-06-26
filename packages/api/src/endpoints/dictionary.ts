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

export interface LocalDictionaryImportJobRequest
  extends LocalDictionaryImportPlanRequest {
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

  async planLocalImport(request: LocalDictionaryImportPlanRequest = {}) {
    return await apiPost("/api/dictionary/local-imports/plan", request);
  },

  async startLocalImportJob(
    request: LocalDictionaryImportJobRequest,
  ): Promise<LocalDictionaryImportJobResponse> {
    return await apiPost("/api/dictionary/local-imports/jobs", request);
  },

  async listLocalImportJobs(): Promise<LocalDictionaryImportJobResponse[]> {
    return await apiGet("/api/dictionary/local-imports/jobs");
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
