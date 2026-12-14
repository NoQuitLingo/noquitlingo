import {
  normalizePdfLoadPolicy,
  type PdfLoadPolicy,
} from "../../utils/pdfLoadPolicy";
import { visualLanguageMetadata } from "./visualLanguage";
import { projectPdfDeliveryUrl } from "../../utils/pdfDelivery";
import { fetchConditionalCacheJson } from "../conditionalJson";
import { CacheReadError } from "../errors";
import type { CacheResource } from "../types";
import type { NavigationRequest } from "./navigation";

export interface PdfManifest {
  id: string;
  source_type: "pdf";
  title: string;
  metadata: {
    document_revision: string;
    content_language?: string;
    language_revision?: string;
    language_source?: string;
    language_rule_version?: number;
    document_asset_path?: "document";
    document_delivery_url?: string;
    page_count: number;
    page_refs: Array<{
      index: number;
      asset_path: string;
      thumbnail_asset_path?: string;
      thumbnail_media_type?: "image/webp";
      width?: number;
      height?: number;
    }>;
    pdf_load_policy?: PdfLoadPolicy;
    text_layer?: PdfManifestTextLayer;
  };
}

interface PdfTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface PdfTextToken {
  id: string;
  text: string;
  normalized?: string;
  bbox?: PdfTextBox;
}
export interface PdfManifestTextLayer {
  pages: Array<{
    page_index: number;
    coordinate_space?: { width: number; height: number };
    spans: Array<
      PdfTextToken & { reading_order?: number; tokens: PdfTextToken[] }
    >;
  }>;
}

const invalid = (): never => {
  throw new CacheReadError("invalid-response");
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
const positive = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : invalid();
const nonnegative = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : invalid();
const text = (value: unknown): string =>
  typeof value === "string" ? value : invalid();
const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : invalid();
function projectToken(input: unknown): PdfTextToken {
  const value = object(input);
  const box = value.bbox == null ? null : object(value.bbox);
  return {
    id: text(value.id),
    text: text(value.text),
    ...(value.normalized != null ? { normalized: text(value.normalized) } : {}),
    ...(box
      ? {
          bbox: {
            x: nonnegative(box.x),
            y: nonnegative(box.y),
            width: positive(box.width),
            height: positive(box.height),
          },
        }
      : {}),
  };
}
function projectTextLayer(
  input: unknown,
  pageCount: number,
): PdfManifestTextLayer {
  const seen = new Set<number>();
  return {
    pages: list(object(input).pages).map((input) => {
      const page = object(input);
      const index = nonnegative(page.page_index);
      if (!Number.isSafeInteger(index) || index >= pageCount || seen.has(index))
        invalid();
      seen.add(index);
      const coordinates =
        page.coordinate_space && typeof page.coordinate_space === "object"
          ? object(page.coordinate_space)
          : null;
      return {
        page_index: index,
        ...(coordinates
          ? {
              coordinate_space: {
                width: positive(coordinates.width),
                height: positive(coordinates.height),
              },
            }
          : {}),
        spans: list(page.spans ?? []).map((input) => {
          const span = object(input);
          return {
            ...projectToken(span),
            ...(span.reading_order != null
              ? { reading_order: nonnegative(span.reading_order) }
              : {}),
            tokens: list(span.tokens ?? []).map(projectToken),
          };
        }),
      };
    }),
  };
}

export function isExactDocumentRevision(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
}

/** Only a document's directory and exact-byte identity. Never restore cursors,
 * annotations, provider availability/jobs, diagnostics, or signed resource URLs.
 * Optional native text is fixed-shape, bound to these same document bytes.
 * OCR results are separate revision-addressed resources. */
export function projectPdfManifest(
  input: unknown,
  sourceId: string,
): PdfManifest {
  const value = object(input);
  const metadata = object(value.metadata);
  if (
    !/^pdf:.+:0$/.test(sourceId) ||
    value.id !== sourceId ||
    value.source_type !== "pdf" ||
    typeof value.title !== "string" ||
    !isExactDocumentRevision(metadata.document_revision) ||
    (metadata.document_asset_path != null &&
      metadata.document_asset_path !== "document")
  )
    invalid();
  const pageCount = positive(metadata.page_count);
  if (
    !Number.isSafeInteger(pageCount) ||
    !Array.isArray(metadata.page_refs) ||
    metadata.page_refs.length !== pageCount
  )
    invalid();
  const pageRefs = (metadata.page_refs as unknown[]).map((value, index) => {
    const page = object(value);
    if (page.index !== index || page.asset_path !== `pages/${index}`) invalid();
    const thumbnail = page.thumbnail_asset_path;
    if (thumbnail != null && thumbnail !== `page-thumbnails/v1/${index}`)
      invalid();
    if (
      page.thumbnail_media_type != null &&
      page.thumbnail_media_type !== "image/webp"
    )
      invalid();
    return {
      index,
      asset_path: `pages/${index}`,
      ...(thumbnail != null
        ? { thumbnail_asset_path: thumbnail as string }
        : {}),
      ...(thumbnail != null
        ? { thumbnail_media_type: "image/webp" as const }
        : {}),
      ...(page.width != null ? { width: positive(page.width) } : {}),
      ...(page.height != null ? { height: positive(page.height) } : {}),
    };
  });
  // Invalid/unknown attestation cannot opt into the patched PDF.js fast path.
  const policy = normalizePdfLoadPolicy(metadata.pdf_load_policy, pageCount);
  const deliveryUrl = projectPdfDeliveryUrl(
    metadata.document_delivery_url,
    metadata.document_revision,
  );
  return {
    id: sourceId,
    source_type: "pdf",
    title: value.title as string,
    metadata: {
      document_revision: metadata.document_revision as string,
      ...visualLanguageMetadata(metadata),
      ...(metadata.document_asset_path
        ? { document_asset_path: "document" as const }
        : {}),
      ...(deliveryUrl ? { document_delivery_url: deliveryUrl } : {}),
      page_count: pageCount,
      page_refs: pageRefs,
      ...(policy ? { pdf_load_policy: policy } : {}),
      ...(metadata.text_layer != null
        ? { text_layer: projectTextLayer(metadata.text_layer, pageCount) }
        : {}),
    },
  };
}

/** Validate optional native text independently from the manifest; a window may
 * not attach text from another source, byte revision, page count or page range. */
export function projectPdfTextWindow(
  input: unknown,
  identity: {
    sourceId: string;
    revision: string;
    pageCount: number;
    minPage: number;
    maxPage: number;
  },
): PdfManifestTextLayer["pages"] {
  const value = object(input);
  const metadata = object(value.metadata);
  if (
    value.id !== identity.sourceId ||
    value.source_type !== "pdf" ||
    metadata.document_revision !== identity.revision
  ) {
    throw Object.assign(new Error("PDF text revision changed"), {
      status: 409,
    });
  }
  if (
    !isExactDocumentRevision(identity.revision) ||
    metadata.page_count !== identity.pageCount
  )
    invalid();
  const layer = metadata.text_layer ?? { pages: [] };
  for (const input of list(object(layer).pages)) {
    const page = object(input);
    // The provider returns page-level extraction failures inside HTTP 200.
    // Dropping their status would permanently misclassify them as text-free.
    if (
      (page.status != null && page.status !== "available") ||
      page.error_code != null
    )
      throw new CacheReadError("unavailable");
  }
  const pages = projectTextLayer(layer, identity.pageCount).pages;
  if (
    pages.some(
      (page) =>
        page.page_index < identity.minPage ||
        page.page_index > identity.maxPage,
    )
  )
    invalid();
  return pages;
}

export function pdfManifestResource(
  request: NavigationRequest,
  sourceId: string,
  _locale: string,
): CacheResource<PdfManifest> {
  return {
    domain: "visual-content",
    denialDomains: ["ocr-result"],
    representation: "pdf-manifest-v1",
    id: sourceId,
    parameters: {},
    validate: (value): value is PdfManifest => {
      try {
        return (
          JSON.stringify(projectPdfManifest(value, sourceId)) ===
          JSON.stringify(value)
        );
      } catch {
        return false;
      }
    },
    fetch: ({ signal, validators }) =>
      fetchConditionalCacheJson({
        signal,
        validators,
        content: {
          key: `visual-manifest/${encodeURIComponent(sourceId)}/v1`,
          revisionOf: (data) => data.metadata.document_revision,
        },
        request: (init) =>
          request(
            `/api/content/local-manifest?${new URLSearchParams({ source_id: sourceId })}`,
            init,
          ),
        project: (value) => projectPdfManifest(value, sourceId),
      }),
  };
}
