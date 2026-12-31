import { normalizeTag } from "@noquitlingo/language-core";
import type { ContentOcrResponse, ContentOcrRegion } from "@noquitlingo/api";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { CacheReadError } from "../errors";
import { utf8ByteLength } from "../identity";
import { CLIENT_CACHE_LIMITS } from "../policies";
import type { CacheResource } from "../types";
import type { NavigationRequest } from "./navigation";
import { isExactDocumentRevision } from "./pdfManifest";

export interface PageOcrIdentity {
  sourceId: string;
  pageIndex: number;
  documentRevision: string;
  languageHint?: string;
}

export function ocrLanguageHint(metadata?: {
  content_language?: string;
  document_revision?: string;
  language_revision?: string;
}) {
  const tag = normalizeTag(
    metadata?.language_revision === metadata?.document_revision
      ? metadata?.content_language
      : undefined,
  );
  return tag === "und" ? undefined : tag;
}

export const PAGE_OCR_LIMITS = Object.freeze({
  maxResponseBytes: 4 * 1024 * 1024,
  maxRegions: 4096,
  maxTextChars: 256 * 1024,
});
const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const text = (value: unknown, max: number): string =>
  typeof value === "string" && value.length <= max ? value : invalid();
const number = (value: unknown, min = 0, max = 1_000_000): number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max
    ? value
    : invalid();
const choice = <T extends string>(value: unknown, allowed: readonly T[]): T =>
  typeof value === "string" && allowed.includes(value as T)
    ? (value as T)
    : invalid();
const boolean = (value: unknown): boolean =>
  typeof value === "boolean" ? value : invalid();
const signature = (value: unknown): string => {
  const result = text(value, 160);
  return /^[a-zA-Z0-9][a-zA-Z0-9._:+-]*$/.test(result) ? result : invalid();
};

function assertIdentity(identity: PageOcrIdentity) {
  if (
    !/^(?:pdf|comic):.+:0$/.test(identity.sourceId) ||
    identity.sourceId.length > 2048 ||
    !isExactDocumentRevision(identity.documentRevision) ||
    (identity.languageHint !== undefined &&
      (identity.languageHint === "und" ||
        normalizeTag(identity.languageHint) !== identity.languageHint)) ||
    !Number.isSafeInteger(identity.pageIndex) ||
    identity.pageIndex < 0
  )
    invalid();
}
function target(input: unknown, index: number) {
  const value = object(input);
  if (
    value.kind !== "page" ||
    value.id !== String(index) ||
    (value.index != null && value.index !== index)
  )
    invalid();
  return { kind: "page" as const, id: String(index), index };
}

/** Renderer-owned projection: region text/geometry only. Neither provider raw
 * payloads, nested duplicate recognition text, diagnostics nor job state are
 * part of a completed reader representation. */
export function projectPageOcrResponse(
  input: unknown,
  identity: PageOcrIdentity,
): ContentOcrResponse {
  assertIdentity(identity);
  const value = object(input);
  if (value.source_id !== identity.sourceId) invalid();
  const page = target(value.target, identity.pageIndex);
  const status = choice(value.status, [
    "missing",
    "queued",
    "scanning",
    "ready",
    "no_text",
    "failed",
    "unavailable",
  ] as const);
  if (status !== "ready" && status !== "no_text") {
    return {
      source_id: identity.sourceId,
      target: page,
      status,
      ...(value.job_id != null ? { job_id: signature(value.job_id) } : {}),
      ...(value.error_code != null
        ? { error_code: signature(value.error_code) }
        : {}),
      ...(value.retry_eligible != null
        ? { retry_eligible: boolean(value.retry_eligible) }
        : {}),
    };
  }
  const result = object(value.result);
  const normalizer = identity.languageHint
    ? `content-ocr-normalizer:v1:lang=${identity.languageHint}`
    : "content-ocr-normalizer:v1";
  if (result.document_revision !== identity.documentRevision)
    throw new CacheReadError("revision-changed");
  if (
    result.source_id !== identity.sourceId ||
    result.source_type !== identity.sourceId.split(":", 1)[0] ||
    result.status !== status ||
    result.schema_version !== "content-ocr-v1" ||
    result.normalization_signature !== normalizer
  )
    invalid();
  const resultTarget = target(result.target, identity.pageIndex);
  const generatedAt = text(result.generated_at, 40);
  if (
    !/^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/.test(generatedAt) ||
    !Number.isFinite(Date.parse(generatedAt))
  )
    invalid();
  if (
    !Array.isArray(result.regions) ||
    result.regions.length > PAGE_OCR_LIMITS.maxRegions ||
    (status === "no_text" && result.regions.length !== 0)
  )
    invalid();
  let textChars = 0;
  const ids = new Set<string>();
  const regions: ContentOcrRegion[] = (result.regions as unknown[]).map(
    (input) => {
      const region = object(input);
      const id = text(region.id, 160);
      if (!id || ids.has(id)) invalid();
      ids.add(id);
      const content = text(region.text, 64 * 1024);
      textChars += content.length;
      if (textChars > PAGE_OCR_LIMITS.maxTextChars) invalid();
      const order = number(region.reading_order);
      if (!Number.isSafeInteger(order)) invalid();
      const box = region.bbox == null ? null : object(region.bbox);
      return {
        id,
        text: content,
        reading_order: order,
        ...(box
          ? {
              bbox: {
                x: number(box.x),
                y: number(box.y),
                width: number(box.width, Number.MIN_VALUE),
                height: number(box.height, Number.MIN_VALUE),
              },
            }
          : {}),
        ...(region.confidence != null
          ? { confidence: number(region.confidence, 0, 1) }
          : {}),
        ...(region.recognition_confidence != null
          ? {
              recognition_confidence: number(
                region.recognition_confidence,
                0,
                1,
              ),
            }
          : {}),
        geometry_quality: choice(region.geometry_quality, [
          "provider",
          "estimated",
          "untrusted",
          "none",
        ] as const),
        geometry_source: choice(region.geometry_source, [
          "line_detector",
          "layout_block",
          "word_detector",
          "recognizer_derived_word",
          "estimated_from_line",
          "none",
        ] as const),
      };
    },
  );
  const projected: ContentOcrResponse = {
    source_id: identity.sourceId,
    target: page,
    status,
    result: {
      source_type: result.source_type as string,
      source_id: identity.sourceId,
      document_revision: identity.documentRevision,
      target: resultTarget,
      status,
      schema_version: "content-ocr-v1",
      engine_signature: signature(result.engine_signature),
      normalization_signature: normalizer,
      generated_at: generatedAt,
      image_width: number(result.image_width, 1),
      image_height: number(result.image_height, 1),
      coordinate_space: choice(result.coordinate_space, [
        "original_image_pixels",
        "preprocessed_image_pixels",
        "unknown",
      ] as const),
      coordinate_unit: choice(result.coordinate_unit, [
        "pixel",
        "relative",
        "unknown",
      ] as const),
      coordinate_origin: choice(result.coordinate_origin, [
        "top_left",
      ] as const),
      geometry_backprojected: boolean(result.geometry_backprojected),
      regions,
    },
  };
  if (
    utf8ByteLength(JSON.stringify(projected)) >
    CLIENT_CACHE_LIMITS.domains["ocr-result"].maxEntryBytes
  )
    invalid();
  return projected;
}

/** GET selects latest completed OCR, so engine identity is in the validated
 * result, not an invented immutable request key. Refresh replaces the slot. */
export function pageOcrResource(
  request: NavigationRequest,
  identity: PageOcrIdentity,
): CacheResource<ContentOcrResponse> {
  assertIdentity(identity);
  return {
    domain: "ocr-result",
    denialDomains: ["visual-content"],
    representation: "page-ocr-latest-v1",
    id: identity.sourceId,
    parameters: {
      documentRevision: identity.documentRevision,
      pageIndex: identity.pageIndex,
      ...(identity.languageHint ? { languageHint: identity.languageHint } : {}),
    },
    validate: (value): value is ContentOcrResponse => {
      try {
        return (
          JSON.stringify(projectPageOcrResponse(value, identity)) ===
          JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    validateStored: (value) => {
      if (!value || typeof value !== "object" || !("status" in value))
        return false;
      return value.status === "ready" || value.status === "no_text";
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        maxResponseBytes: PAGE_OCR_LIMITS.maxResponseBytes,
        content: {
          key: `page-ocr/${encodeURIComponent(`${identity.sourceId}:${identity.pageIndex}`)}/v1`,
          revisionOf: (data) => data.result?.document_revision ?? "missing",
        },
        request: (init) =>
          request(
            `/api/content/ocr?${new URLSearchParams({
              source_id: identity.sourceId,
              retained_result: "true",
              target_kind: "page",
              target_id: String(identity.pageIndex),
              document_revision: identity.documentRevision,
            })}`,
            init,
          ),
        project: (input) => projectPageOcrResponse(input, identity),
      }),
  };
}
