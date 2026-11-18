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
  | {
      type: "PDF_PAGE_RENDERED";
      sourceId: string;
      pageIndex: number;
      documentRevision?: string;
    }
  | { type: "PDF_INTERACTION"; sourceId: string }
  | {
      type: "PDF_READY";
      sourceId: string;
      documentRevision?: string;
      title?: string;
      pageCount: number;
      annotationCount: number;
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
  | { type: "REFRESH_ANNOTATIONS" }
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
    case "GO_TO_PAGE":
      return isFiniteNumber(parsed.pageIndex)
        ? { type: "GO_TO_PAGE", pageIndex: parsed.pageIndex }
        : null;
    case "REFRESH_ANNOTATIONS":
      return { type: "REFRESH_ANNOTATIONS" };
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
