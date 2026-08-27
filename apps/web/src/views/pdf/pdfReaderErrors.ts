import type {
  PdfReaderErrorCode,
  PdfReaderErrorOperation,
} from "./mobilePdfBridge";

export type PdfReaderErrorOptions = {
  operation: PdfReaderErrorOperation;
  fallbackMessage: string;
  fatal: boolean;
};

export type PdfReaderErrorDetails = {
  code: PdfReaderErrorCode;
  operation: PdfReaderErrorOperation;
  message: string;
  status?: number;
  retryable: boolean;
  fatal: boolean;
};

type ErrorLike = {
  name?: unknown;
  message?: unknown;
  status?: unknown;
  details?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readDetailCode = (value: unknown): string | null => {
  if (!isRecord(value)) return null;
  if (typeof value.code === "string") return value.code;
  return readDetailCode(value.detail);
};

const safeMessage = (error: unknown, fallback: string) => {
  const message =
    isRecord(error) && typeof error.message === "string"
      ? error.message.trim()
      : "";
  return (message || fallback).slice(0, 240);
};

export const classifyPdfReaderError = (
  error: unknown,
  options: PdfReaderErrorOptions,
): PdfReaderErrorDetails => {
  const errorLike = (isRecord(error) ? error : {}) as ErrorLike;
  const status =
    typeof errorLike.status === "number" &&
    Number.isInteger(errorLike.status) &&
    errorLike.status >= 100 &&
    errorLike.status <= 599
      ? errorLike.status
      : undefined;
  const detailCode = readDetailCode(errorLike.details);
  const base = {
    operation: options.operation,
    fatal: options.fatal,
    status,
  };

  if (status === 401) {
    return {
      ...base,
      code: "auth_required",
      message: "Authentication required.",
      retryable: true,
    };
  }
  if (status === 403) {
    return {
      ...base,
      code: "access_denied",
      message: "This PDF is not available to the active account.",
      retryable: false,
    };
  }
  if (
    status === 409 ||
    detailCode === "pdf_revision_changed" ||
    detailCode === "pdf_revision_unavailable"
  ) {
    return {
      ...base,
      code: "document_revision_changed",
      message: "The PDF changed and must be reloaded.",
      retryable: true,
    };
  }
  if (status === 413) {
    return {
      ...base,
      code: "document_too_large",
      message: "This PDF exceeds the configured reading limit.",
      retryable: false,
    };
  }
  if (status === 400 || status === 422) {
    return {
      ...base,
      code: "invalid_request",
      message: safeMessage(error, options.fallbackMessage),
      retryable: false,
    };
  }
  if (
    status === 503 &&
    (options.operation === "ocr_status" || options.operation === "ocr_scan")
  ) {
    return {
      ...base,
      code: "ocr_unavailable",
      message: safeMessage(error, "OCR is unavailable on this server."),
      retryable: false,
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      ...base,
      code: "service_unavailable",
      message: safeMessage(error, options.fallbackMessage),
      retryable: true,
    };
  }
  if (errorLike.name === "AbortError") {
    return {
      ...base,
      code: "request_cancelled",
      message: options.fallbackMessage,
      retryable: true,
    };
  }
  if (errorLike.name === "TypeError" || error instanceof TypeError) {
    return {
      ...base,
      code: "network_error",
      message: "The PDF server could not be reached.",
      retryable: true,
    };
  }
  return {
    ...base,
    code: "unknown_error",
    message: safeMessage(error, options.fallbackMessage),
    retryable: false,
  };
};
