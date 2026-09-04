import { apiGet, apiPost } from "../auth";

export type ContentOcrTargetKind =
  | "page"
  | "image_block"
  | "image_asset"
  | "fixed_layout_page"
  | "client_capture";

export interface ContentOcrTarget {
  kind: ContentOcrTargetKind;
  id: string;
  index?: number | null;
  label?: string | null;
}

export interface ContentOcrBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContentOcrWord {
  id: string;
  text: string;
  bbox?: ContentOcrBBox | null;
  polygon?: number[][];
  confidence?: number | null;
  geometry_quality?: "provider" | "estimated" | "untrusted" | "none";
  geometry_source?:
    | "word_detector"
    | "recognizer_derived_word"
    | "estimated_from_line"
    | "none";
}

export interface ContentOcrLine {
  id: string;
  text: string;
  reading_order: number;
  bbox?: ContentOcrBBox | null;
  polygon?: number[][];
  confidence?: number | null;
  geometry_quality?: "provider" | "estimated" | "untrusted" | "none";
  geometry_source?:
    "line_detector" | "layout_block" | "estimated_from_line" | "none";
  words?: ContentOcrWord[];
}

export interface ContentOcrRegion {
  id: string;
  text: string;
  reading_order: number;
  reading_order_path?: number[];
  bbox?: ContentOcrBBox | null;
  polygon?: number[][];
  confidence?: number | null;
  detection_confidence?: number | null;
  recognition_confidence?: number | null;
  recognition_quality?: "provider" | "normalized" | "unknown";
  geometry_quality: "provider" | "estimated" | "untrusted" | "none";
  geometry_source:
    | "line_detector"
    | "layout_block"
    | "word_detector"
    | "recognizer_derived_word"
    | "estimated_from_line"
    | "none";
  provider_granularity?: "region" | "line" | "word" | "text";
  interaction_granularity?:
    "region_token_chooser" | "line_token_chooser" | "direct_word" | "text_only";
  text_consistency?: "normalized" | "provider_inconsistent" | "unknown";
  lines?: ContentOcrLine[];
  words?: ContentOcrWord[];
}

export interface ContentOcrDiagnostics {
  latency_ms?: number | null;
  dropped_invalid_region_count?: number;
  truncated?: boolean;
}

export interface ContentOcrTriggerPolicy {
  default:
    | "manual_current_target"
    | "on_overlay_enabled"
    | "prefetch_adjacent"
    | "manual_item_batch";
  allowed?: Array<
    | "manual_current_target"
    | "on_overlay_enabled"
    | "prefetch_adjacent"
    | "manual_item_batch"
  >;
  phase2_allowed?: Array<"manual_item_batch">;
}

export interface ContentOcrResult {
  source_type: string;
  source_id: string;
  document_revision?: string | null;
  target: ContentOcrTarget;
  status: "ready" | "no_text";
  image_width: number;
  image_height: number;
  schema_version?: "content-ocr-v1";
  engine_signature?: string;
  normalization_signature?: string;
  generated_at?: string;
  presentation_profile?:
    | "image_overlay"
    | "token_chooser_only"
    | "text_layer"
    | "capture_overlay"
    | "debug_overlay";
  trigger_policy?: ContentOcrTriggerPolicy;
  source_context?: Record<string, unknown> | null;
  coordinate_space:
    "original_image_pixels" | "preprocessed_image_pixels" | "unknown";
  coordinate_origin?: "top_left";
  coordinate_unit: "pixel" | "relative" | "unknown";
  geometry_backprojected: boolean;
  preprocessing_applied?: string[];
  transform_history?: string[];
  diagnostics?: ContentOcrDiagnostics;
  regions?: ContentOcrRegion[];
}

export interface ContentOcrResponse {
  status:
    | "missing"
    | "queued"
    | "scanning"
    | "ready"
    | "no_text"
    | "failed"
    | "unavailable";
  source_id: string;
  target: ContentOcrTarget;
  result?: ContentOcrResult | null;
  job_id?: string | null;
  error_code?: string | null;
  retry_eligible?: boolean;
}

export interface ContentOcrJobResponse {
  schema_version?: string;
  job_id: number;
  source_id: string;
  source_type: "comic";
  scope: "item";
  trigger: "manual_item_batch";
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  total_targets: number;
  processed_targets: number;
  ready_targets: number;
  no_text_targets: number;
  failed_targets: number;
  progress_percent: number;
  last_error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface ContentOcrJobStatusResponse {
  schema_version?: string;
  job?: ContentOcrJobResponse | null;
}

export const contentOcrApi = {
  getStatus(
    sourceId: string,
    target: Pick<ContentOcrTarget, "kind" | "id">,
    options?: RequestInit,
    requestOptions?: { documentRevision?: string },
  ): Promise<ContentOcrResponse> {
    const documentRevision = requestOptions?.documentRevision;
    return apiGet(
      `/api/content/ocr?source_id=${encodeURIComponent(sourceId)}&target_kind=${encodeURIComponent(
        target.kind,
      )}&target_id=${encodeURIComponent(target.id)}${
        documentRevision
          ? `&document_revision=${encodeURIComponent(documentRevision)}`
          : ""
      }`,
      options,
    ) as Promise<ContentOcrResponse>;
  },

  scan(
    sourceId: string,
    target: ContentOcrTarget,
    options?: RequestInit,
    requestOptions?: { force?: boolean; documentRevision?: string },
  ): Promise<ContentOcrResponse> {
    return apiPost(
      "/api/content/ocr/scan",
      {
        source_id: sourceId,
        ...(requestOptions?.documentRevision
          ? { document_revision: requestOptions.documentRevision }
          : {}),
        target,
        trigger: "manual_current_target",
        force: requestOptions?.force ?? false,
      },
      options,
    ) as Promise<ContentOcrResponse>;
  },

  startItemJob(
    sourceId: string,
    requestOptions?: { force?: boolean },
  ): Promise<ContentOcrJobResponse> {
    return apiPost("/api/content/ocr/jobs", {
      source_id: sourceId,
      scope: "item",
      trigger: "manual_item_batch",
      force: requestOptions?.force ?? false,
    }) as Promise<ContentOcrJobResponse>;
  },

  getItemJob(
    sourceId: string,
    options?: RequestInit,
  ): Promise<ContentOcrJobStatusResponse> {
    return apiGet(
      `/api/content/ocr/jobs?source_id=${encodeURIComponent(sourceId)}&scope=item`,
      options,
    ) as Promise<ContentOcrJobStatusResponse>;
  },
};
