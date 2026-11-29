import { runWithRequestDeadline } from "@lumoralingo/api";
import { utf8ByteLength } from "../clientCache/identity";
import {
  isPdfReaderSessionAdmitted,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "../utils/pdfReaderSession";
import {
  assertPdfAnnotationDocument,
  isPdfAnnotationClientId,
  isPdfAnnotationId,
  parsePdfAnnotation,
  parsePdfAnnotationInput,
  PDF_ANNOTATION_DEADLINE_MS,
  PDF_ANNOTATION_MAX_MESSAGE_CHARS,
  PDF_ANNOTATION_MAX_PENDING,
  type PdfAnnotationCursor,
  type PdfAnnotationList,
  type PdfAnnotationsPort,
} from "./contracts";

export type PdfAnnotationsErrorCode =
  | "invalid-data"
  | "storage-unavailable"
  | "retired"
  | "conflict"
  | "restricted"
  | "capacity";
export type PdfAnnotationsHostMessage =
  | {
      type: "PDF_ANNOTATIONS_RESULT";
      requestId: number;
      ok: true;
      result: unknown;
    }
  | {
      type: "PDF_ANNOTATIONS_RESULT";
      requestId: number;
      ok: false;
      code: PdfAnnotationsErrorCode;
    }
  | { type: "PDF_ANNOTATIONS_CHANGED"; revision: string };

const codes = new Set<PdfAnnotationsErrorCode>([
  "invalid-data",
  "storage-unavailable",
  "retired",
  "conflict",
  "restricted",
  "capacity",
]);
export function isPdfAnnotationsErrorCode(
  value: unknown,
): value is PdfAnnotationsErrorCode {
  return codes.has(value as PdfAnnotationsErrorCode);
}
function fail(code: PdfAnnotationsErrorCode = "invalid-data"): never {
  throw Object.assign(new Error(code), { code });
}
export function pdfAnnotationsErrorCode(
  error: unknown,
): PdfAnnotationsErrorCode {
  const code =
    error && typeof error === "object"
      ? (error as { code?: unknown }).code
      : undefined;
  return isPdfAnnotationsErrorCode(code) ? code : "storage-unavailable";
}
export function pdfAnnotationBridgeRecord(
  value: unknown,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail();
  return value as Record<string, unknown>;
}
export function assertPdfAnnotationBridgeKeys(
  row: Record<string, unknown>,
  allowed: readonly string[],
): void {
  if (Object.keys(row).some((key) => !allowed.includes(key))) fail();
}
export function parsePdfAnnotationCursor(value: unknown): PdfAnnotationCursor {
  const row = pdfAnnotationBridgeRecord(value);
  assertPdfAnnotationBridgeKeys(row, ["order", "id"]);
  for (const key of ["order", "id"]) {
    if (
      typeof row[key] !== "string" ||
      !row[key].length ||
      row[key].length > 200 ||
      /[\u0000-\u001f\u007f]/.test(row[key])
    )
      fail();
  }
  return { order: row.order as string, id: row.id as string };
}
export function parsePdfAnnotationBridgeOptions(value: unknown): {
  localOnly?: boolean;
  refresh?: boolean;
  after?: PdfAnnotationCursor;
} {
  if (value === undefined) return {};
  const row = pdfAnnotationBridgeRecord(value);
  assertPdfAnnotationBridgeKeys(row, ["localOnly", "refresh", "after"]);
  if (
    (row.localOnly !== undefined && typeof row.localOnly !== "boolean") ||
    (row.refresh !== undefined && typeof row.refresh !== "boolean")
  )
    fail();
  return {
    ...(row.localOnly !== undefined
      ? { localOnly: row.localOnly as boolean }
      : {}),
    ...(row.refresh !== undefined ? { refresh: row.refresh as boolean } : {}),
    ...(row.after !== undefined
      ? { after: parsePdfAnnotationCursor(row.after) }
      : {}),
  };
}
export function parsePdfAnnotationBridgeInput(value: unknown) {
  const row = pdfAnnotationBridgeRecord(value);
  assertPdfAnnotationBridgeKeys(row, [
    "source_type",
    "source_id",
    "annotation_type",
    "document_revision",
    "page_index",
    "text",
    "rects",
    "color",
    "coordinate_space",
    "page_box",
    "page_x",
    "page_y",
    "page_width",
    "page_height",
    "page_user_unit",
    "page_rotation",
    "pdf_quad_points",
    "selector",
  ]);
  if (Array.isArray(row.rects))
    for (const rect of row.rects) {
      assertPdfAnnotationBridgeKeys(pdfAnnotationBridgeRecord(rect), [
        "left",
        "top",
        "width",
        "height",
      ]);
    }
  if (Array.isArray(row.pdf_quad_points))
    for (const quad of row.pdf_quad_points) {
      assertPdfAnnotationBridgeKeys(pdfAnnotationBridgeRecord(quad), [
        "x1",
        "y1",
        "x2",
        "y2",
        "x3",
        "y3",
        "x4",
        "y4",
      ]);
    }
  if (row.selector != null)
    assertPdfAnnotationBridgeKeys(pdfAnnotationBridgeRecord(row.selector), [
      "kind",
      "exact",
      "prefix",
      "suffix",
      "page_text_hash",
      "start_offset",
      "end_offset",
    ]);
  try {
    return parsePdfAnnotationInput(row);
  } catch {
    return fail();
  }
}
export function parsePdfAnnotationBridgeList(
  value: unknown,
  sourceId: string,
  revision: string,
): PdfAnnotationList {
  const row = pdfAnnotationBridgeRecord(value);
  assertPdfAnnotationBridgeKeys(row, ["items", "complete", "next", "issue"]);
  if (
    !Array.isArray(row.items) ||
    row.items.length > 256 ||
    typeof row.complete !== "boolean" ||
    (row.issue !== undefined &&
      row.issue !== "conflict" &&
      row.issue !== "restricted") ||
    (row.issue !== undefined && row.complete)
  )
    fail();
  const items = (row.items as unknown[]).map((value) => {
    let annotation;
    try {
      annotation = parsePdfAnnotation(value);
    } catch (error) {
      return fail(
        pdfAnnotationsErrorCode(error) === "capacity"
          ? "capacity"
          : "invalid-data",
      );
    }
    if (
      annotation.source_id !== sourceId ||
      annotation.document_revision !== revision
    )
      fail();
    return annotation;
  });
  return {
    items,
    complete: row.complete as boolean,
    next: row.next === null ? null : parsePdfAnnotationCursor(row.next),
    ...(row.issue ? { issue: row.issue as "conflict" | "restricted" } : {}),
  };
}

/** Receives only the already authenticated session payload. Native owns the port
 * and its durable journal; a lost IPC reply cannot undo an accepted write. */
export function createPdfAnnotationsHost(options: {
  session: PdfReaderSession;
  isCurrent(): boolean;
  port: PdfAnnotationsPort;
  getManifest(
    revision: string,
    signal: AbortSignal,
  ): Promise<{
    sourceId: string;
    revision: string;
    pageCount: number;
  } | null>;
  postMessage(message: PdfAnnotationsHostMessage): void;
  now?: () => number;
}) {
  let alive = true,
    lastId = 0,
    pending = 0;
  const lifetime = new AbortController();
  let subscribedRevision: string | null = null,
    unsubscribe: (() => void) | null = null;
  const now = options.now ?? Date.now;
  const current = () =>
    alive &&
    options.isCurrent() &&
    isPdfReaderSessionAdmitted(options.session, now());
  const send = (message: PdfAnnotationsHostMessage) => {
    if (!current()) return;
    try {
      if (
        utf8ByteLength(wrapPdfReaderMessage(options.session, message)) <=
        PDF_ANNOTATION_MAX_MESSAGE_CHARS
      )
        options.postMessage(message);
      else if (message.type === "PDF_ANNOTATIONS_RESULT")
        options.postMessage({
          type: message.type,
          requestId: message.requestId,
          ok: false,
          code: "capacity",
        });
    } catch {
      /* A failed transport does not roll back a durable mutation. */
    }
  };
  const subscribe = (revision: string) => {
    if (revision === subscribedRevision) return;
    unsubscribe?.();
    unsubscribe = null;
    subscribedRevision = null;
    unsubscribe = options.port.subscribe(
      options.session.sourceId,
      revision,
      () => {
        if (current() && subscribedRevision === revision)
          send({ type: "PDF_ANNOTATIONS_CHANGED", revision });
      },
    );
    subscribedRevision = revision;
  };
  return {
    handle(input: unknown): boolean {
      if (
        !input ||
        typeof input !== "object" ||
        (input as { type?: unknown }).type !== "PDF_ANNOTATIONS_REQUEST"
      )
        return false;
      const row = input as Record<string, unknown>;
      if (
        !current() ||
        !Number.isSafeInteger(row.requestId) ||
        (row.requestId as number) <= lastId
      )
        return true;
      const requestId = row.requestId as number;
      lastId = requestId;
      const reject = (code: PdfAnnotationsErrorCode) =>
        send({ type: "PDF_ANNOTATIONS_RESULT", requestId, ok: false, code });
      const expiresAt = row.expiresAt;
      if (
        typeof expiresAt !== "number" ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt > now() + PDF_ANNOTATION_DEADLINE_MS
      ) {
        reject("invalid-data");
        return true;
      }
      if (expiresAt <= now()) {
        reject("retired");
        return true;
      }
      if (pending >= PDF_ANNOTATION_MAX_PENDING) {
        reject("storage-unavailable");
        return true;
      }
      const check = () => {
        if (!current() || now() >= expiresAt) fail("retired");
      };
      const document = (sourceId: unknown, revision: unknown) => {
        try {
          assertPdfAnnotationDocument(sourceId, revision);
        } catch {
          fail();
        }
        if (sourceId !== options.session.sourceId) fail();
      };
      pending++;
      void runWithRequestDeadline(
        async (signal) => {
          check();
          if (
            utf8ByteLength(wrapPdfReaderMessage(options.session, row)) >
            PDF_ANNOTATION_MAX_MESSAGE_CHARS
          )
            fail();
          const common = ["type", "requestId", "expiresAt", "operation"];
          if (row.operation === "list") {
            assertPdfAnnotationBridgeKeys(row, [
              ...common,
              "sourceId",
              "revision",
              "options",
            ]);
            document(row.sourceId, row.revision);
            const listOptions = parsePdfAnnotationBridgeOptions(row.options);
            subscribe(row.revision as string);
            check();
            const result = await options.port.list(
              row.sourceId as string,
              row.revision as string,
              { ...listOptions, signal },
            );
            check();
            return parsePdfAnnotationBridgeList(
              result,
              row.sourceId as string,
              row.revision as string,
            );
          }
          if (row.operation === "create") {
            assertPdfAnnotationBridgeKeys(row, [
              ...common,
              "clientId",
              "value",
            ]);
            if (!isPdfAnnotationClientId(row.clientId)) fail();
            const value = parsePdfAnnotationBridgeInput(row.value);
            document(value.source_id, value.document_revision);
            const manifest = await options.getManifest(
              value.document_revision,
              signal,
            );
            check();
            if (!manifest) return fail("storage-unavailable");
            if (
              manifest.sourceId !== value.source_id ||
              !Number.isSafeInteger(manifest.pageCount) ||
              manifest.pageCount < 1
            )
              fail();
            if (manifest.revision !== value.document_revision) fail("conflict");
            if (manifest.pageCount <= value.page_index) fail();
            subscribe(value.document_revision);
            check();
            const result = await options.port.create(row.clientId, value);
            check();
            let annotation;
            try {
              annotation = parsePdfAnnotation(result);
            } catch {
              return fail();
            }
            if (
              annotation.source_id !== value.source_id ||
              annotation.document_revision !== value.document_revision ||
              annotation.client_id !== row.clientId
            )
              fail();
            return annotation;
          }
          if (row.operation === "delete") {
            assertPdfAnnotationBridgeKeys(row, [
              ...common,
              "sourceId",
              "revision",
              "id",
            ]);
            document(row.sourceId, row.revision);
            if (!isPdfAnnotationId(row.id)) fail();
            check();
            await options.port.remove(
              row.sourceId as string,
              row.revision as string,
              row.id,
            );
            check();
            return null;
          }
          return fail();
        },
        Math.max(1, expiresAt - now()),
        lifetime.signal,
      )
        .then(
          (result) => {
            if (current() && now() < expiresAt)
              send({
                type: "PDF_ANNOTATIONS_RESULT",
                requestId,
                ok: true,
                result,
              });
          },
          (error) => {
            if (current() && now() < expiresAt)
              reject(pdfAnnotationsErrorCode(error));
          },
        )
        .finally(() => {
          pending--;
        });
      return true;
    },
    dispose() {
      alive = false;
      lifetime.abort();
      unsubscribe?.();
      unsubscribe = null;
      subscribedRevision = null;
    },
  };
}
