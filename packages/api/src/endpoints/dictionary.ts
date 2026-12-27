/**
 * Dictionary API Endpoints
 *
 * Dictionary lookup functionality.
 */

import { apiGet, apiPost, authFetch, type FetchImplementation } from "../auth";
import { runWithRequestDeadline } from "../requestDeadline";
import type { components } from "../schema";
import { isLearningLanguage } from "@noquitlingo/language-core";

export type DictionaryEntry = components["schemas"]["DictionaryEntry"];
export type StandaloneLookupExplainRequest =
  components["schemas"]["StandaloneLookupExplainRequest"];
export type StandaloneLookupExplainResponse =
  components["schemas"]["StandaloneLookupExplainResponse"];
export type DictionaryTranslation =
  components["schemas"]["DictionaryTranslation"];

export interface DictionarySourceSummary {
  source_id: string;
  display_name: string;
  kind: "free" | "local" | "custom" | "internal";
  format: string;
  capabilities: string[];
  status: "ready" | "missing" | "error";
  entry_count?: number | null;
  artifact_version: number;
  headword_language?: string;
  entry_languages?: string[];
  pronunciation_languages?: string[];
  translation_languages?: string[];
  is_synthetic?: boolean;
  license?: {
    name?: string | null;
    url?: string | null;
    redistributable: boolean;
  } | null;
}

export type DictionaryRuntimeState =
  "ready" | "unconfigured" | "invalid" | "unavailable";

export interface DictionaryRuntimeStatus {
  state: DictionaryRuntimeState;
  source_count: number;
  queryable_source_count: number;
  issues: Array<{ code: string }>;
}

export interface DictionarySourceListResponse {
  items: DictionarySourceSummary[];
  runtime?: DictionaryRuntimeStatus;
}

export interface DictionaryLookupResponse {
  source_id: string;
  word: string;
  found: boolean;
  entry?: DictionaryEntry | null;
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

type DictionaryReadOptions = {
  learningLanguage?: string | null;
  signal?: AbortSignal;
  cache?: RequestCache;
  isCurrent?: () => boolean;
};

// Send both HTTP and browser storage hints for this session-only transport.
// Default Reading calls retain their own policy.
const dictionaryReadOptions = (options?: DictionaryReadOptions) => {
  if (!options) return undefined;
  const { learningLanguage: _, ...request } = options;
  return request.cache === "no-store"
    ? { ...request, headers: { "Cache-Control": "no-store" } }
    : request;
};

export function dictionaryLanguagePath(
  path: string,
  learningLanguage?: string | null,
) {
  if (learningLanguage === undefined || learningLanguage === "en") return path;
  if (!isLearningLanguage(learningLanguage))
    throw new RangeError("unsupported_language");
  return (
    path +
    (path.includes("?") ? "&" : "?") +
    "learning_language=" +
    encodeURIComponent(learningLanguage)
  );
}

/**
 * Dictionary API client
 */
export const dictionaryApi = {
  streamExplanation(
    payload: StandaloneLookupExplainRequest,
    options: Pick<DictionaryReadOptions, "signal" | "isCurrent">,
    fetchImplementation?: FetchImplementation,
  ): Promise<Response> {
    return authFetch(
      "/api/dictionary/explain-selection",
      {
        ...options,
        method: "POST",
        body: JSON.stringify(payload),
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "Cache-Control": "no-store",
        },
        cache: "no-store",
        mutationNotification: "none",
      },
      fetchImplementation,
    );
  },

  async explainSelection(
    payload: StandaloneLookupExplainRequest,
    options?: Pick<DictionaryReadOptions, "signal" | "isCurrent">,
  ): Promise<StandaloneLookupExplainResponse> {
    return runWithRequestDeadline(
      (signal) =>
        apiPost("/api/dictionary/explain-selection", payload, {
          ...options,
          signal,
          cache: "no-store",
          headers: { "Cache-Control": "no-store" },
          mutationNotification: "none",
        }),
      70_000,
      options?.signal,
    );
  },

  async listSources(
    options?: DictionaryReadOptions,
  ): Promise<DictionarySourceListResponse> {
    return await apiGet(
      dictionaryLanguagePath(
        "/api/dictionary/sources",
        options?.learningLanguage,
      ),
      dictionaryReadOptions(options),
    );
  },

  async lookupSource(
    sourceId: string,
    word: string,
    options?: DictionaryReadOptions,
  ): Promise<DictionaryLookupResponse> {
    return await apiGet(
      dictionaryLanguagePath(
        `/api/dictionary/sources/${encodeURIComponent(sourceId)}/lookup/${encodeURIComponent(word)}`,
        options?.learningLanguage,
      ),
      dictionaryReadOptions(options),
    );
  },

  async lookupSources(
    word: string,
    sourceIds?: string[],
    options?: DictionaryReadOptions,
  ): Promise<DictionaryMultiLookupResponse> {
    const query =
      sourceIds && sourceIds.length > 0
        ? `?${sourceIds
            .map((sourceId) => `source_id=${encodeURIComponent(sourceId)}`)
            .join("&")}`
        : "";
    return await apiGet(
      dictionaryLanguagePath(
        `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${query}`,
        options?.learningLanguage,
      ),
      dictionaryReadOptions(options),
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
};
