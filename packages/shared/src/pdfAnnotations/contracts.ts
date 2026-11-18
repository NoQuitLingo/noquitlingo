import type {
  PdfAnnotationInput,
  PdfAnnotationResponse,
} from "@lumoralingo/api";
import { utf8ByteLength } from "../clientCache/identity";
import { LOCAL_DATA_LIMITS } from "../localData/contracts";

export type { PdfAnnotationInput };
export type PdfAnnotationId = number | string;
export type PdfAnnotationStatus =
  "saved" | "pending" | "conflict" | "restricted";
export type PdfAnnotation = Omit<
  PdfAnnotationResponse,
  "id" | "source_type" | "annotation_type"
> & {
  id: PdfAnnotationId;
  source_type: "pdf";
  annotation_type: "highlight";
  status: PdfAnnotationStatus;
};
export interface PdfAnnotationCursor {
  order: string;
  id: string;
}
export interface PdfAnnotationList {
  items: PdfAnnotation[];
  complete: boolean;
  next: PdfAnnotationCursor | null;
  issue?: "conflict" | "restricted";
}
/** Native and ordinary app adapters implement this same narrow document port.
 * It exposes domain operations, never the underlying database or HTTP paths. */
export interface PdfAnnotationsPort {
  list(
    sourceId: string,
    revision: string,
    options?: {
      signal?: AbortSignal;
      localOnly?: boolean;
      refresh?: boolean;
      after?: PdfAnnotationCursor;
    },
  ): Promise<PdfAnnotationList>;
  create(clientId: string, value: PdfAnnotationInput): Promise<PdfAnnotation>;
  remove(
    sourceId: string,
    revision: string,
    id: PdfAnnotationId,
  ): Promise<void>;
  subscribe(
    sourceId: string,
    revision: string,
    listener: () => void,
  ): () => void;
}
export const PDF_ANNOTATION_MAX_MESSAGE_CHARS = 512 * 1024;
export const PDF_ANNOTATION_DEADLINE_MS = 15_000;
export const PDF_ANNOTATION_MAX_PENDING = 4;
export const isPdfAnnotationClientId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
export const isPdfAnnotationId = (value: unknown): value is PdfAnnotationId =>
  (typeof value === "number" && Number.isSafeInteger(value) && value > 0) ||
  (typeof value === "string" &&
    value.startsWith("client:") &&
    isPdfAnnotationClientId(value.slice(7)));
export function assertPdfAnnotationDocument(
  sourceId: unknown,
  revision: unknown,
): void {
  if (
    typeof sourceId !== "string" ||
    sourceId.length > 1024 ||
    !/^pdf:[^:]+:0$/.test(sourceId) ||
    typeof revision !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(revision)
  )
    invalid();
}
function invalid(): never {
  throw new Error("Invalid PDF annotation");
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
function optionalNumber(value: unknown, positive = false): number | null {
  if (value === undefined || value === null) return null;
  if (!finite(value) || (positive && value <= 0)) return invalid();
  return value;
}
function optionalText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || [...value].length > max) return invalid();
  return value;
}
export class PdfAnnotationCapacityError extends Error {
  readonly code = "capacity";
  constructor() {
    super("capacity");
    this.name = "PdfAnnotationCapacityError";
  }
}
/** Strict NEW-create projection, also used for bridge input and replay matching.
 * Historical reads must not inherit these new-write size limits. */
export function parsePdfAnnotationInput(value: unknown): PdfAnnotationInput {
  return parseGeometry(value, true);
}
function parseGeometry(value: unknown, newCreate: boolean): PdfAnnotationInput {
  const row = object(value);
  if (newCreate && JSON.stringify(row).length > 128 * 1024) invalid();
  if (
    !newCreate &&
    ((Array.isArray(row.rects) && row.rects.length > 20_000) ||
      (Array.isArray(row.pdf_quad_points) &&
        row.pdf_quad_points.length > 20_000))
  )
    throw new PdfAnnotationCapacityError();
  assertPdfAnnotationDocument(row.source_id, row.document_revision);
  if (
    row.source_type !== "pdf" ||
    row.annotation_type !== "highlight" ||
    !Number.isSafeInteger(row.page_index) ||
    (row.page_index as number) < 0 ||
    typeof row.text !== "string" ||
    !row.text.trim() ||
    (newCreate && [...row.text].length > 4096) ||
    !["yellow", "green", "blue", "pink", "purple"].includes(
      row.color as string,
    ) ||
    !Array.isArray(row.rects) ||
    row.rects.length < 1 ||
    (newCreate && row.rects.length > 256)
  )
    invalid();
  const rects = row.rects.map((value) => {
    const r = object(value);
    const { left, top, width, height } = r;
    if (
      !finite(left) ||
      !finite(top) ||
      !finite(width) ||
      !finite(height) ||
      left < 0 ||
      top < 0 ||
      width <= 0 ||
      height <= 0 ||
      left + width > 1 ||
      top + height > 1
    )
      return invalid();
    return { left, top, width, height };
  });
  const coordinate = row.coordinate_space ?? null;
  if (
    coordinate !== null &&
    coordinate !== "page_normalized_top_left_v1" &&
    coordinate !== "pdf_user_space_v1"
  )
    invalid();
  const pageBox = row.page_box ?? null,
    rotation = row.page_rotation ?? null;
  if (pageBox !== null && pageBox !== "cropBox" && pageBox !== "mediaBox")
    invalid();
  if (rotation !== null && ![0, 90, 180, 270].includes(rotation as number))
    invalid();
  const pageX = optionalNumber(row.page_x),
    pageY = optionalNumber(row.page_y);
  const pageWidth = optionalNumber(row.page_width, true),
    pageHeight = optionalNumber(row.page_height, true);
  const userUnit = optionalNumber(row.page_user_unit, true);
  if (userUnit !== null && userUnit > 75000) invalid();
  let quads: PdfAnnotationInput["pdf_quad_points"] = null;
  if (row.pdf_quad_points !== undefined && row.pdf_quad_points !== null) {
    if (
      coordinate !== "pdf_user_space_v1" ||
      !Array.isArray(row.pdf_quad_points) ||
      !row.pdf_quad_points.length ||
      (newCreate && row.pdf_quad_points.length > 256)
    )
      invalid();
    quads = (row.pdf_quad_points as unknown[]).map((value) => {
      const q = object(value);
      const { x1, y1, x2, y2, x3, y3, x4, y4 } = q;
      if (
        !finite(x1) ||
        !finite(y1) ||
        !finite(x2) ||
        !finite(y2) ||
        !finite(x3) ||
        !finite(y3) ||
        !finite(x4) ||
        !finite(y4)
      )
        return invalid();
      const points = [
        [x1, y1],
        [x2, y2],
        [x4, y4],
        [x3, y3],
      ];
      const area = points.reduce((sum, [x, y], i) => {
        const next = points[(i + 1) % 4];
        return sum + x * next[1] - next[0] * y;
      }, 0);
      if (Math.abs(area) <= 1e-9) invalid();
      const tolerance = Math.max(pageWidth ?? 0, pageHeight ?? 0) * 0.01 + 1;
      if (
        points.some(
          ([x, y]) =>
            x < (pageX ?? 0) - tolerance ||
            x > (pageX ?? 0) + (pageWidth ?? 0) + tolerance ||
            y < (pageY ?? 0) - tolerance ||
            y > (pageY ?? 0) + (pageHeight ?? 0) + tolerance,
        )
      )
        invalid();
      return { x1, y1, x2, y2, x3, y3, x4, y4 };
    });
  }
  if (
    coordinate === "pdf_user_space_v1" &&
    (pageBox === null ||
      pageX === null ||
      pageY === null ||
      pageWidth === null ||
      pageHeight === null ||
      userUnit === null ||
      rotation === null ||
      !quads?.length)
  )
    invalid();
  let selector: PdfAnnotationInput["selector"] = null;
  if (row.selector !== undefined && row.selector !== null) {
    const s = object(row.selector);
    const exact = optionalText(
      s.exact,
      newCreate ? 4096 : LOCAL_DATA_LIMITS.recordBytes,
    );
    if (
      s.kind !== "pdf-text-range" ||
      !exact?.trim() ||
      exact.trim().replace(/\s+/g, " ") !== row.text.trim().replace(/\s+/g, " ")
    )
      invalid();
    const start = optionalNumber(s.start_offset),
      end = optionalNumber(s.end_offset);
    if (
      (start === null) !== (end === null) ||
      (start !== null &&
        (!Number.isSafeInteger(start) ||
          start < 0 ||
          !Number.isSafeInteger(end) ||
          end! <= start))
    )
      invalid();
    const hash = optionalText(s.page_text_hash, 128);
    if (hash !== null && !hash.length) invalid();
    selector = {
      kind: "pdf-text-range",
      exact: exact!,
      prefix: optionalText(s.prefix, 256),
      suffix: optionalText(s.suffix, 256),
      page_text_hash: hash,
      start_offset: start,
      end_offset: end,
    };
  }
  return {
    source_type: "pdf",
    source_id: row.source_id as string,
    annotation_type: "highlight",
    document_revision: row.document_revision as string,
    page_index: row.page_index as number,
    text: newCreate ? row.text.trim() : row.text,
    rects,
    color: row.color as PdfAnnotationInput["color"],
    coordinate_space: coordinate as PdfAnnotationInput["coordinate_space"],
    page_box: pageBox as PdfAnnotationInput["page_box"],
    page_x: pageX,
    page_y: pageY,
    page_width: pageWidth,
    page_height: pageHeight,
    page_user_unit: userUnit,
    page_rotation: rotation as PdfAnnotationInput["page_rotation"],
    pdf_quad_points: quads,
    selector,
  };
}
/** Allowlisted historical/durable read. Keep original text and every geometry
 * element; exceeding the business-record budget fails instead of truncating. */
export function parsePdfAnnotation(value: unknown): PdfAnnotation {
  const row = object(value),
    geometry = parseGeometry(row, false);
  if (
    !isPdfAnnotationId(row.id) ||
    typeof row.user_id !== "string" ||
    row.user_id.length > 200 ||
    !["saved", "pending", "conflict", "restricted"].includes(
      row.status as string,
    ) ||
    typeof row.created_at !== "string" ||
    !Number.isFinite(Date.parse(row.created_at)) ||
    typeof row.updated_at !== "string" ||
    !Number.isFinite(Date.parse(row.updated_at)) ||
    (row.client_id != null && !isPdfAnnotationClientId(row.client_id)) ||
    (row.deleted_at != null &&
      (typeof row.deleted_at !== "string" ||
        !Number.isFinite(Date.parse(row.deleted_at))))
  )
    invalid();
  if (typeof row.id === "string" && row.id !== `client:${row.client_id}`)
    invalid();
  const annotation: PdfAnnotation = {
    ...geometry,
    id: row.id,
    user_id: row.user_id,
    client_id: (row.client_id as string | null) ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: (row.deleted_at as string | null) ?? null,
    status: row.status as PdfAnnotationStatus,
  };
  if (
    utf8ByteLength(JSON.stringify(annotation)) > LOCAL_DATA_LIMITS.recordBytes
  )
    throw new PdfAnnotationCapacityError();
  return annotation;
}
