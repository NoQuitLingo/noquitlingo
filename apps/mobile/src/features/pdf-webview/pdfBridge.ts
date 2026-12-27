import { pdfReaderDocumentGuard } from "./pdfWebOrigin";
import {
  message as describeMessage,
  type MessageDescriptor,
  type SupportedUiLocale,
} from "@noquitlingo/i18n";
import {
  wrapPdfReaderMessage,
  type PdfReaderSession,
  type PdfProgressHostMessage,
} from "@noquitlingo/shared/pdf-reader";
import {
  isPdfAnnotationId,
  type PdfAnnotationId,
  type PdfAnnotationInput,
  type PdfAnnotationsHostMessage,
} from "@noquitlingo/shared/pdf-annotations";
import {
  isExactDocumentRevision,
  type PdfCacheHostMessage,
} from "@noquitlingo/shared/client-cache";

export type PdfBridgeRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type PdfReaderErrorCode =
  | "auth_required"
  | "access_denied"
  | "document_revision_changed"
  | "document_too_large"
  | "network_error"
  | "ocr_unavailable"
  | "service_unavailable"
  | "request_cancelled"
  | "invalid_request"
  | "unknown_error";

export type PdfReaderErrorOperation =
  | "bundle"
  | "document"
  | "page"
  | "annotations"
  | "ocr_status"
  | "ocr_scan"
  | "progress";

export type PdfSelectionHeaderState = {
  id: number;
  canLookup: boolean;
  canHighlight: boolean;
};

export type PdfReaderBridgeMessage =
  | { type: "PDF_RELOAD"; sourceId: string }
  | { type: "PDF_OFFLINE_PAGE"; sourceId: string; readable: boolean }
  | { type: "PDF_AUTH_REQUIRED"; sourceId: string; requestId: number }
  | {
      type: "PDF_PAGE_RENDERED";
      sourceId: string;
      pageIndex: number;
      documentRevision?: string;
    }
  | { type: "PDF_INTERACTION"; sourceId: string }
  | {
      type: "PDF_CONTENT_CHANGED";
      sourceId: string;
      operation: "progress" | "ocr";
    }
  | {
      type: "PDF_READY";
      contentLanguage?: string;
      sourceId: string;
      documentRevision?: string;
      title?: string;
      pageCount: number;
      annotationCount?: number;
      supportsHighlightsToolbar?: true;
    }
  | { type: "PAGE_CHANGED"; sourceId: string; pageIndex: number }
  | {
      type: "PDF_DIAGNOSTICS";
      sourceId: string;
      mode: "learning" | "read-only";
      capabilities: Record<string, unknown>;
    }
  | {
      type: "TEXT_SELECTED";
      sourceId: string;
      text: string;
      pageIndex: number;
      rects: PdfBridgeRect[];
    }
  | {
      type: "PDF_SELECTION_HEADER";
      sourceId: string;
      selection: PdfSelectionHeaderState | null;
    }
  | {
      type: "WORD_TAPPED";
      sourceId: string;
      text: string;
      pageIndex: number;
      context?: string;
    }
  | {
      type: "HIGHLIGHT_CREATED";
      annotation: { source_id: string; id: PdfAnnotationId; text?: string };
    }
  | { type: "HIGHLIGHT_DELETED"; annotationId: PdfAnnotationId }
  | {
      type: "PDF_ERROR";
      sourceId: string;
      message?: string;
      code?: PdfReaderErrorCode;
      operation?: PdfReaderErrorOperation;
      status?: number;
      retryable?: boolean;
      fatal?: boolean;
    };

export type PdfReaderErrorAction = "retry_document" | "show_error" | "ignore";

export type PdfReaderShellFailureAction = "fallback_visual" | "show_error";

export type NativePdfReaderMessage =
  | PdfProgressHostMessage
  | PdfAnnotationsHostMessage
  | PdfCacheHostMessage
  | {
      type: "SET_AUTH";
      accessToken: string | null;
      retry?: boolean;
      requestId?: number;
    }
  | { type: "PDF_AUTH_FAILED"; requestId: number; status: 401 | 503 }
  | { type: "RETIRE" }
  | { type: "GO_TO_PAGE"; pageIndex: number }
  | { type: "PDF_CONNECTIVITY"; online: boolean }
  | { type: "REFRESH_ANNOTATIONS" }
  | { type: "PDF_HIGHLIGHTS"; action: "attach" | "toggle" }
  | {
      type: "PDF_SELECTION_ACTION";
      selectionId: number;
      action: "lookup" | "clear";
    }
  | {
      type: "PDF_SELECTION_ACTION";
      selectionId: number;
      action: "highlight";
      color: PdfAnnotationInput["color"];
    }
  | { type: "SET_THEME"; colorScheme: "light" | "dark" }
  | { type: "SET_LOCALE"; locale: SupportedUiLocale };

export type PdfLookupRequest = {
  lookupText: string;
  contextText: string;
  sourceType: "pdf";
  sourceId: string;
  pageIndex: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isHttpStatus = (value: unknown): value is number =>
  isFiniteNumber(value) &&
  Number.isInteger(value) &&
  value >= 100 &&
  value <= 599;

const PDF_READER_ERROR_CODES = new Set<PdfReaderErrorCode>([
  "auth_required",
  "access_denied",
  "document_revision_changed",
  "document_too_large",
  "network_error",
  "ocr_unavailable",
  "service_unavailable",
  "request_cancelled",
  "invalid_request",
  "unknown_error",
]);

const PDF_READER_ERROR_OPERATIONS = new Set<PdfReaderErrorOperation>([
  "bundle",
  "document",
  "page",
  "annotations",
  "ocr_status",
  "ocr_scan",
  "progress",
]);

const isRect = (value: unknown): value is PdfBridgeRect =>
  isRecord(value) &&
  isFiniteNumber(value.left) &&
  isFiniteNumber(value.top) &&
  isFiniteNumber(value.width) &&
  isFiniteNumber(value.height);

const parseJson = (value: string) => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

export const isAllowedPdfReaderUrl = (
  url: string,
  expectedReaderUrl: string,
) => {
  try {
    const expected = new URL(expectedReaderUrl);
    return (
      /^https?:$/.test(expected.protocol) &&
      !expected.username &&
      !expected.password &&
      !expected.search &&
      url.split("#")[0] === expectedReaderUrl
    );
  } catch {
    return false;
  }
};

/** Message transport only; navigation and auth injection still require the reader path. */
export const isAllowedPdfReaderMessageUrl = (
  url: string,
  expectedReaderUrl: string,
) => {
  // Android's WebMessageListener reports sourceOrigin, while the legacy bridge
  // and iOS report the full URL. The session envelope remains mandatory for both.
  if (isAllowedPdfReaderUrl(url, expectedReaderUrl)) return true;
  try {
    const { origin } = new URL(expectedReaderUrl);
    return origin !== "null" && (url === origin || url === `${origin}/`);
  } catch {
    return false;
  }
};

export const parsePdfReaderBridgeMessage = (
  value: string,
  expectedSourceId: string,
): PdfReaderBridgeMessage | null => {
  const parsed = parseJson(value);
  if (!isRecord(parsed) || typeof parsed.type !== "string") return null;

  switch (parsed.type) {
    case "PDF_RELOAD":
      return parsed.sourceId === expectedSourceId
        ? { type: "PDF_RELOAD", sourceId: expectedSourceId }
        : null;
    case "PDF_AUTH_REQUIRED":
      return parsed.sourceId === expectedSourceId &&
        Number.isSafeInteger(parsed.requestId) &&
        Number(parsed.requestId) > 0
        ? {
            type: "PDF_AUTH_REQUIRED",
            sourceId: expectedSourceId,
            requestId: Number(parsed.requestId),
          }
        : null;
    case "PDF_OFFLINE_PAGE":
      return parsed.sourceId === expectedSourceId &&
        typeof parsed.readable === "boolean"
        ? {
            type: "PDF_OFFLINE_PAGE",
            sourceId: expectedSourceId,
            readable: parsed.readable,
          }
        : null;
    case "PDF_PAGE_RENDERED":
      return parsed.sourceId === expectedSourceId &&
        Number.isSafeInteger(parsed.pageIndex) &&
        Number(parsed.pageIndex) >= 0
        ? {
            type: "PDF_PAGE_RENDERED",
            sourceId: expectedSourceId,
            pageIndex: Number(parsed.pageIndex),
            ...(isExactDocumentRevision(parsed.documentRevision)
              ? { documentRevision: parsed.documentRevision }
              : {}),
          }
        : null;
    case "PDF_INTERACTION":
      return parsed.sourceId === expectedSourceId
        ? { type: "PDF_INTERACTION", sourceId: expectedSourceId }
        : null;
    case "PDF_READY":
      if (
        parsed.sourceId !== expectedSourceId ||
        !isFiniteNumber(parsed.pageCount)
      )
        return null;
      return {
        type: "PDF_READY",
        ...(typeof parsed.contentLanguage === "string"
          ? { contentLanguage: parsed.contentLanguage }
          : {}),
        sourceId: expectedSourceId,
        ...(isExactDocumentRevision(parsed.documentRevision)
          ? { documentRevision: parsed.documentRevision }
          : {}),
        title: typeof parsed.title === "string" ? parsed.title : undefined,
        pageCount: parsed.pageCount,
        ...(parsed.supportsHighlightsToolbar === true
          ? { supportsHighlightsToolbar: true as const }
          : {}),
        annotationCount: isFiniteNumber(parsed.annotationCount)
          ? parsed.annotationCount
          : undefined,
      };
    case "PDF_CONTENT_CHANGED":
      if (
        parsed.sourceId !== expectedSourceId ||
        (parsed.operation !== "progress" && parsed.operation !== "ocr")
      )
        return null;
      return {
        type: "PDF_CONTENT_CHANGED",
        sourceId: expectedSourceId,
        operation: parsed.operation,
      };
    case "PAGE_CHANGED":
      if (
        parsed.sourceId !== expectedSourceId ||
        !isFiniteNumber(parsed.pageIndex)
      )
        return null;
      return {
        type: "PAGE_CHANGED",
        sourceId: expectedSourceId,
        pageIndex: parsed.pageIndex,
      };
    case "PDF_DIAGNOSTICS":
      if (
        parsed.sourceId !== expectedSourceId ||
        (parsed.mode !== "learning" && parsed.mode !== "read-only") ||
        !isRecord(parsed.capabilities)
      )
        return null;
      return {
        type: "PDF_DIAGNOSTICS",
        sourceId: expectedSourceId,
        mode: parsed.mode,
        capabilities: parsed.capabilities,
      };
    case "TEXT_SELECTED":
      if (
        parsed.sourceId !== expectedSourceId ||
        typeof parsed.text !== "string" ||
        !isFiniteNumber(parsed.pageIndex)
      )
        return null;
      if (!Array.isArray(parsed.rects) || !parsed.rects.every(isRect))
        return null;
      return {
        type: "TEXT_SELECTED",
        sourceId: expectedSourceId,
        text: parsed.text,
        pageIndex: parsed.pageIndex,
        rects: parsed.rects,
      };
    case "PDF_SELECTION_HEADER": {
      if (parsed.sourceId !== expectedSourceId) return null;
      const { selection } = parsed;
      const header = {
        type: "PDF_SELECTION_HEADER",
        sourceId: expectedSourceId,
      } as const;
      if (selection === null) return { ...header, selection: null };
      if (
        !isRecord(selection) ||
        !isFiniteNumber(selection.id) ||
        !Number.isSafeInteger(selection.id) ||
        selection.id < 1 ||
        typeof selection.canLookup !== "boolean" ||
        typeof selection.canHighlight !== "boolean"
      )
        return null;
      const { id, canLookup, canHighlight } = selection;
      return { ...header, selection: { id, canLookup, canHighlight } };
    }
    case "WORD_TAPPED":
      if (
        parsed.sourceId !== expectedSourceId ||
        typeof parsed.text !== "string" ||
        !isFiniteNumber(parsed.pageIndex)
      )
        return null;
      return {
        type: "WORD_TAPPED",
        sourceId: expectedSourceId,
        text: parsed.text,
        pageIndex: parsed.pageIndex,
        context:
          typeof parsed.context === "string" ? parsed.context : undefined,
      };
    case "HIGHLIGHT_CREATED":
      if (
        !isRecord(parsed.annotation) ||
        parsed.annotation.source_id !== expectedSourceId ||
        !isPdfAnnotationId(parsed.annotation.id)
      )
        return null;
      return {
        type: "HIGHLIGHT_CREATED",
        annotation: {
          source_id: expectedSourceId,
          id: parsed.annotation.id,
          text:
            typeof parsed.annotation.text === "string"
              ? parsed.annotation.text
              : undefined,
        },
      };
    case "HIGHLIGHT_DELETED":
      if (parsed.sourceId !== undefined && parsed.sourceId !== expectedSourceId)
        return null;
      return isPdfAnnotationId(parsed.annotationId)
        ? { type: "HIGHLIGHT_DELETED", annotationId: parsed.annotationId }
        : null;
    case "PDF_ERROR": {
      if (parsed.sourceId !== expectedSourceId) return null;
      if (
        parsed.code !== undefined &&
        (typeof parsed.code !== "string" ||
          !PDF_READER_ERROR_CODES.has(parsed.code as PdfReaderErrorCode))
      )
        return null;
      if (
        parsed.operation !== undefined &&
        (typeof parsed.operation !== "string" ||
          !PDF_READER_ERROR_OPERATIONS.has(
            parsed.operation as PdfReaderErrorOperation,
          ))
      )
        return null;
      if (parsed.status !== undefined && !isHttpStatus(parsed.status)) {
        return null;
      }
      if (
        (parsed.retryable !== undefined &&
          typeof parsed.retryable !== "boolean") ||
        (parsed.fatal !== undefined && typeof parsed.fatal !== "boolean")
      )
        return null;
      return {
        type: "PDF_ERROR",
        sourceId: expectedSourceId,
        message:
          typeof parsed.message === "string"
            ? parsed.message.slice(0, 240)
            : undefined,
        code: parsed.code as PdfReaderErrorCode | undefined,
        operation: parsed.operation as PdfReaderErrorOperation | undefined,
        status: parsed.status as number | undefined,
        retryable:
          typeof parsed.retryable === "boolean" ? parsed.retryable : undefined,
        fatal: typeof parsed.fatal === "boolean" ? parsed.fatal : undefined,
      };
    }
    default:
      return null;
  }
};

export const buildNativePdfReaderScript = (
  message: NativePdfReaderMessage,
  session: PdfReaderSession,
) => `
  (function () {
    if (!(${pdfReaderDocumentGuard(session)})) return;
    window.dispatchEvent(new MessageEvent('message', { data: ${JSON.stringify(wrapPdfReaderMessage(session, message))} }));
  })();
  true;
`;

export function getPdfReaderErrorAction(
  message: Extract<PdfReaderBridgeMessage, { type: "PDF_ERROR" }>,
): PdfReaderErrorAction {
  // The embedded transport has already attempted one native-owned renewal.
  if (message.code === "auth_required") return "show_error";
  if (message.code === "document_revision_changed" && message.retryable) {
    return "retry_document";
  }
  if (message.fatal === false) return "ignore";
  return "show_error";
}

export function getPdfReaderFailureMessage(
  message: Extract<PdfReaderBridgeMessage, { type: "PDF_ERROR" }>,
): MessageDescriptor {
  switch (message.code) {
    case "access_denied":
      return describeMessage("content:pdf.accountNoAccess");
    case "document_too_large":
      return describeMessage("content:pdf.tooLargeVisual");
    case "network_error":
      return describeMessage("content:pdf.serverUnavailable");
    case "ocr_unavailable":
      return describeMessage("content:pdf.textRecognitionUnavailable");
    case "service_unavailable":
      return describeMessage("errors:service.title");
    case "document_revision_changed":
      return describeMessage("content:pdf.changedWhileOpen");
    case "auth_required":
      return describeMessage("content:pdf.sessionExpired");
    case "invalid_request":
    case "request_cancelled":
    case "unknown_error":
    default:
      return describeMessage("content:pdf.couldNotOpenTitle");
  }
}

export function getPdfReaderShellFailureAction(options: {
  isDevelopment: boolean;
  visualFallbackAvailable: boolean;
}): PdfReaderShellFailureAction {
  return !options.isDevelopment && options.visualFallbackAvailable
    ? "fallback_visual"
    : "show_error";
}

export const buildPdfLookupRequest = (
  message: PdfReaderBridgeMessage,
): PdfLookupRequest | null => {
  if (message.type !== "WORD_TAPPED") {
    return null;
  }

  const lookupText = message.text.trim();
  if (!lookupText) return null;

  return {
    lookupText,
    contextText: message.context?.trim() ? message.context.trim() : lookupText,
    sourceType: "pdf",
    sourceId: message.sourceId,
    pageIndex: Math.max(0, Math.floor(message.pageIndex)),
  };
};
