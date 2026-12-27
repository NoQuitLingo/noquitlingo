import { apiGet, apiPost } from "./auth";
import {
  dictionaryLanguagePath,
  type DictionarySourceSummary,
} from "@noquitlingo/api";
import type {
  DictionaryRuntimeStatus,
  LocalDictionaryImportCapabilitiesResponse,
  LocalDictionaryImportJobResponse,
  LocalDictionaryImportPlanResponse,
} from "@noquitlingo/api";

export type {
  DictionaryRuntimeStatus,
  LocalDictionaryImportCapabilitiesResponse,
  LocalDictionaryImportJobResponse,
  LocalDictionaryImportPlanResponse,
  LocalDictionaryImportPlanSource,
} from "@noquitlingo/api";

export type { DictionarySourceSummary };

export interface DictionarySourceListResponse {
  items: DictionarySourceSummary[];
  runtime?: DictionaryRuntimeStatus;
}

export interface DictionaryLookupResponse {
  source_id: string;
  word: string;
  found: boolean;
  entry?: unknown | null;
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

export const dictionaryApi = {
  async listSources(options?: {
    learningLanguage?: string | null;
  }): Promise<DictionarySourceListResponse> {
    return apiGet(
      dictionaryLanguagePath(
        "/api/dictionary/sources",
        options?.learningLanguage,
      ),
    ) as Promise<DictionarySourceListResponse>;
  },

  async lookupSources(
    word: string,
    sourceIds?: string[],
    options?: { learningLanguage?: string | null },
  ): Promise<DictionaryMultiLookupResponse> {
    const query =
      sourceIds && sourceIds.length > 0
        ? `?${sourceIds
            .map((sourceId) => `source_id=${encodeURIComponent(sourceId)}`)
            .join("&")}`
        : "";
    return apiGet(
      dictionaryLanguagePath(
        `/api/dictionary/sources/lookup/${encodeURIComponent(word)}${query}`,
        options?.learningLanguage,
      ),
    ) as Promise<DictionaryMultiLookupResponse>;
  },

  async planLocalImport(
    request: LocalDictionaryImportPlanRequest = {},
  ): Promise<LocalDictionaryImportPlanResponse> {
    return apiPost(
      "/api/dictionary/local-imports/plan",
      request,
    ) as Promise<LocalDictionaryImportPlanResponse>;
  },

  async getLocalImportCapabilities(): Promise<LocalDictionaryImportCapabilitiesResponse> {
    return apiGet(
      "/api/dictionary/local-imports/capabilities",
    ) as Promise<LocalDictionaryImportCapabilitiesResponse>;
  },

  async startLocalImportJob(
    request: LocalDictionaryImportJobRequest,
  ): Promise<LocalDictionaryImportJobResponse> {
    return apiPost(
      "/api/dictionary/local-imports/jobs",
      request,
    ) as Promise<LocalDictionaryImportJobResponse>;
  },

  async listLocalImportJobs(): Promise<LocalDictionaryImportJobResponse[]> {
    return apiGet("/api/dictionary/local-imports/jobs") as Promise<
      LocalDictionaryImportJobResponse[]
    >;
  },

  async getLocalImportJob(
    jobId: string,
  ): Promise<LocalDictionaryImportJobResponse> {
    return apiGet(
      `/api/dictionary/local-imports/jobs/${encodeURIComponent(jobId)}`,
    ) as Promise<LocalDictionaryImportJobResponse>;
  },

  async cancelLocalImportJob(
    jobId: string,
  ): Promise<LocalDictionaryImportJobResponse> {
    return apiPost(
      `/api/dictionary/local-imports/jobs/${encodeURIComponent(jobId)}/cancel`,
      {},
    ) as Promise<LocalDictionaryImportJobResponse>;
  },

  async retryLocalImportJob(
    jobId: string,
  ): Promise<LocalDictionaryImportJobResponse> {
    return apiPost(
      `/api/dictionary/local-imports/jobs/${encodeURIComponent(jobId)}/retry`,
      {},
    ) as Promise<LocalDictionaryImportJobResponse>;
  },
};
