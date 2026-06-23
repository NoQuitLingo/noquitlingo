export type PdfReadOnlyReason =
  | "runtime_missing_pdfjs_feature"
  | "runtime_missing_selection_api"
  | "document_load_failed"
  | "text_layer_unavailable"
  | "auth_unavailable";

export type PdfRuntimeCapabilities = {
  userAgent: string;
  pdfjsVersion?: string;
  workerConfigured: boolean;
  hasPromiseWithResolvers: boolean;
  hasPromiseTry: boolean;
  hasUrlParse: boolean;
  hasReadableStreamAsyncIterator: boolean;
  hasArrayBufferTransferToFixedLength: boolean;
  hasTextSelectionApi: boolean;
  hasRangeClientRects: boolean;
  hasIntersectionObserver: boolean;
  hasResizeObserver: boolean;
  backendTextLayerFallbackAvailable: boolean;
  learningModeSupported: boolean;
  readOnlyReason?: PdfReadOnlyReason;
};

type PdfRuntimeCapabilityOverrides = Partial<Omit<PdfRuntimeCapabilities, "learningModeSupported" | "readOnlyReason">>;

type DiagnosticsEnv = {
  VITE_MOBILE_PDF_DIAGNOSTICS?: string | boolean;
};

const resolveReadOnlyReason = (capabilities: Omit<PdfRuntimeCapabilities, "learningModeSupported" | "readOnlyReason">): PdfReadOnlyReason | undefined => {
  if (!capabilities.hasTextSelectionApi || !capabilities.hasRangeClientRects) {
    return "runtime_missing_selection_api";
  }
  if (
    !capabilities.hasPromiseWithResolvers ||
    !capabilities.hasPromiseTry ||
    !capabilities.hasUrlParse ||
    !capabilities.hasReadableStreamAsyncIterator ||
    !capabilities.hasArrayBufferTransferToFixedLength
  ) {
    return "runtime_missing_pdfjs_feature";
  }
  return undefined;
};

export const detectPdfRuntimeCapabilities = (overrides: PdfRuntimeCapabilityOverrides = {}): PdfRuntimeCapabilities => {
  const promiseConstructor = Promise as PromiseConstructor & { withResolvers?: unknown; try?: unknown };
  const urlConstructor = URL as typeof URL & { parse?: unknown };
  const readableStreamPrototype = typeof ReadableStream === "undefined"
    ? null
    : ReadableStream.prototype as ReadableStream<unknown> & { [Symbol.asyncIterator]?: unknown };
  const arrayBufferPrototype = ArrayBuffer.prototype as ArrayBuffer & { transferToFixedLength?: unknown };
  const base = {
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    pdfjsVersion: undefined,
    workerConfigured: false,
    hasPromiseWithResolvers: typeof promiseConstructor.withResolvers === "function",
    hasPromiseTry: typeof promiseConstructor.try === "function",
    hasUrlParse: typeof urlConstructor.parse === "function",
    hasReadableStreamAsyncIterator: typeof readableStreamPrototype?.[Symbol.asyncIterator] === "function",
    hasArrayBufferTransferToFixedLength: typeof arrayBufferPrototype.transferToFixedLength === "function",
    hasTextSelectionApi: typeof window !== "undefined" && typeof window.getSelection === "function",
    hasRangeClientRects: typeof Range !== "undefined" && typeof Range.prototype.getClientRects === "function",
    hasIntersectionObserver: typeof IntersectionObserver !== "undefined",
    hasResizeObserver: typeof ResizeObserver !== "undefined",
    backendTextLayerFallbackAvailable: true,
    ...overrides,
  } satisfies Omit<PdfRuntimeCapabilities, "learningModeSupported" | "readOnlyReason">;
  const readOnlyReason = resolveReadOnlyReason(base);
  return {
    ...base,
    learningModeSupported: !readOnlyReason,
    ...(readOnlyReason ? { readOnlyReason } : {}),
  };
};

export const isMobilePdfDiagnosticsEnabled = (env: DiagnosticsEnv = import.meta.env as DiagnosticsEnv): boolean => {
  const value = env.VITE_MOBILE_PDF_DIAGNOSTICS;
  return value === true || value === "true" || value === "1";
};
