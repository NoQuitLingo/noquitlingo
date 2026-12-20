import { isSupportedUiLocale, type SupportedUiLocale } from "@lumoralingo/i18n";
import { wrapPdfReaderMessage } from "@lumoralingo/shared/pdf-reader";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
} from "../../lib/nativePdfSession";

import type { ContentAnnotation } from "../../api/contentAnnotations";
import type {
  PdfRuntimeCapabilities,
  PdfReadOnlyReason,
} from "./pdfRuntimeCapabilities";
import type { PdfTextSelection } from "./PdfJsPage";
import {
  PDF_HIGHLIGHT_COLORS,
  type PdfHighlightColor,
} from "./pdfHighlightColors";

export type MobilePdfRect = {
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

export type PdfReaderToNativeMessage =
  | { type: "PDF_RELOAD"; sourceId: string }
  | { type: "PDF_OFFLINE_PAGE"; sourceId: string; readable: boolean }
  | {
      type: "PDF_PAGE_RENDERED";
      sourceId: string;
      pageIndex: number;
      documentRevision?: string;
    }
  | { type: "PDF_INTERACTION"; sourceId: string }
  | {
      type: "PDF_READY";
      contentLanguage?: string;
      sourceId: string;
      documentRevision?: string;
      title?: string;
      pageCount: number;
      annotationCount: number;
      supportsHighlightsToolbar?: true;
      mode?: "learning" | "read-only";
      readOnlyReason?: PdfReadOnlyReason;
    }
  | { type: "PAGE_CHANGED"; sourceId: string; pageIndex: number }
  | {
      type: "PDF_DIAGNOSTICS";
      sourceId: string;
      mode: "learning" | "read-only";
      capabilities: PdfRuntimeCapabilities;
    }
  | {
      type: "TEXT_SELECTED";
      sourceId: string;
      pageIndex: number;
      text: string;
      rects: PdfTextSelection["rects"];
    }
  | {
      type: "PDF_SELECTION_HEADER";
      sourceId: string;
      selection: {
        id: number;
        canLookup: boolean;
        canHighlight: boolean;
      } | null;
    }
  | {
      type: "WORD_TAPPED";
      sourceId: string;
      pageIndex: number;
      text: string;
      context?: string;
    }
  | { type: "HIGHLIGHT_CREATED"; annotation: ContentAnnotation }
  | { type: "HIGHLIGHT_DELETED"; annotationId: number | string }
  | {
      type: "PDF_ERROR";
      sourceId: string;
      code?: PdfReaderErrorCode;
      operation?: PdfReaderErrorOperation;
      status?: number;
      retryable?: boolean;
      fatal?: boolean;
    };

export type NativeToPdfReaderMessage =
  | {
      type: "SET_AUTH";
      accessToken: string | null;
      retry?: boolean;
    }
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
      color: PdfHighlightColor;
    }
  | { type: "SET_THEME"; colorScheme: "light" | "dark" }
  | { type: "SET_LOCALE"; locale: SupportedUiLocale };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isColorScheme = (value: unknown): value is "light" | "dark" =>
  value === "light" || value === "dark";

export const parseNativeToPdfReaderMessage = (
  value: unknown,
): NativeToPdfReaderMessage | null => {
  const parsed = typeof value === "string" ? safeJsonParse(value) : value;
  if (!isRecord(parsed) || typeof parsed.type !== "string") return null;

  switch (parsed.type) {
    case "SET_AUTH":
      // Correlated credential replies belong to the runtime, not UI reloads.
      if (parsed.requestId !== undefined) return null;
      if (
        (typeof parsed.accessToken === "string" ||
          parsed.accessToken === null) &&
        parsed.baseUrl === undefined &&
        (parsed.retry === undefined || typeof parsed.retry === "boolean")
      ) {
        return {
          type: "SET_AUTH",
          accessToken: parsed.accessToken,
          retry: parsed.retry === true,
        };
      }
      return null;
    case "PDF_CONNECTIVITY":
      return typeof parsed.online === "boolean"
        ? { type: "PDF_CONNECTIVITY", online: parsed.online }
        : null;
    case "GO_TO_PAGE":
      return isFiniteNumber(parsed.pageIndex)
        ? { type: "GO_TO_PAGE", pageIndex: parsed.pageIndex }
        : null;
    case "REFRESH_ANNOTATIONS":
      return { type: "REFRESH_ANNOTATIONS" };
    case "PDF_HIGHLIGHTS":
      return parsed.action === "attach" || parsed.action === "toggle"
        ? { type: "PDF_HIGHLIGHTS", action: parsed.action }
        : null;
    case "PDF_SELECTION_ACTION": {
      const { selectionId, action } = parsed;
      if (
        typeof selectionId !== "number" ||
        !Number.isSafeInteger(selectionId) ||
        selectionId < 1
      )
        return null;
      if (action === "lookup" || action === "clear")
        return { type: "PDF_SELECTION_ACTION", selectionId, action };
      if (action !== "highlight") return null;
      const color = PDF_HIGHLIGHT_COLORS.find(
        ({ id }) => id === parsed.color,
      )?.id;
      return color
        ? { type: "PDF_SELECTION_ACTION", selectionId, action, color }
        : null;
    }
    case "SET_THEME":
      return isColorScheme(parsed.colorScheme)
        ? { type: "SET_THEME", colorScheme: parsed.colorScheme }
        : null;
    case "SET_LOCALE":
      return isSupportedUiLocale(parsed.locale)
        ? { type: "SET_LOCALE", locale: parsed.locale }
        : null;
    default:
      return null;
  }
};

export const postPdfReaderMessage = (message: PdfReaderToNativeMessage) => {
  const session = getNativePdfSession();
  if (!session || !isNativePdfSessionActive()) return;
  const bridge = window.ReactNativeWebView;
  if (!bridge || typeof bridge.postMessage !== "function") return;
  bridge.postMessage(wrapPdfReaderMessage(session, message));
};

const safeJsonParse = (value: string) => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};
