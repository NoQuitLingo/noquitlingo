import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";

import type {
  PdfReaderErrorCode,
  PdfReaderErrorOperation,
} from "./mobilePdfBridge";

export type PdfReaderErrorOptions = {
  operation: PdfReaderErrorOperation;
  fallbackMessageDescriptor: MessageDescriptor;
  fatal: boolean;
};

export type PdfReaderErrorDetails = {
  code: PdfReaderErrorCode;
  operation: PdfReaderErrorOperation;
  messageDescriptor: MessageDescriptor;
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
      messageDescriptor: describeMessage("content:pdf.authRequired"),
      retryable: true,
    };
  }
  if (status === 403) {
    return {
      ...base,
      code: "access_denied",
      messageDescriptor: describeMessage("content:pdf.wrongAccount"),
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
      messageDescriptor: describeMessage("content:pdf.revisionChanged"),
      retryable: true,
    };
  }
  if (status === 413) {
    return {
      ...base,
      code: "document_too_large",
      messageDescriptor: describeMessage("content:pdf.tooLarge"),
      retryable: false,
    };
  }
  if (status === 400 || status === 422) {
    return {
      ...base,
      code: "invalid_request",
      messageDescriptor: options.fallbackMessageDescriptor,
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
      messageDescriptor: describeMessage("content:pdf.ocrUnavailableServer"),
      retryable: false,
    };
  }
  if (status !== undefined && status >= 500) {
    return {
      ...base,
      code: "service_unavailable",
      messageDescriptor: options.fallbackMessageDescriptor,
      retryable: true,
    };
  }
  if (errorLike.name === "AbortError") {
    return {
      ...base,
      code: "request_cancelled",
      messageDescriptor: options.fallbackMessageDescriptor,
      retryable: true,
    };
  }
  if (errorLike.name === "TypeError" || error instanceof TypeError) {
    return {
      ...base,
      code: "network_error",
      messageDescriptor: describeMessage("content:pdf.serverUnavailable"),
      retryable: true,
    };
  }
  return {
    ...base,
    code: "unknown_error",
    messageDescriptor: options.fallbackMessageDescriptor,
    retryable: false,
  };
};
