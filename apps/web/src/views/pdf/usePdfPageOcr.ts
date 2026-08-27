import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { ContentOcrResult } from "../../api/comic";
import { scanPdfOcrPage } from "../../api/pdf";
import { waitForPdfOcrTerminal } from "./pdfOcrPolling";
import type {
  PdfReaderErrorDetails,
  PdfReaderErrorOptions,
} from "./pdfReaderErrors";

export type PdfOcrCapability = {
  available?: boolean | null;
  triggers?: string[];
  provider?: string;
  execution?: string;
  reason?: string | null;
};

export type PdfPageOcrStatus =
  | "missing"
  | "checking"
  | "scanning"
  | "ready"
  | "no_text"
  | "failed"
  | "unavailable";

type PdfReaderErrorReporter = (
  error: unknown,
  options: PdfReaderErrorOptions,
) => PdfReaderErrorDetails;

type UsePdfPageOcrOptions = {
  sourceId: string | null;
  documentRevision: string | null;
  pageIndex: number;
  pageCount: number;
  resourceGeneration: number;
  capability?: PdfOcrCapability;
  reportError: PdfReaderErrorReporter;
};

const revisionMismatchError = {
  status: 409,
  details: { code: "pdf_revision_changed" },
};

export function usePdfPageOcr({
  sourceId,
  documentRevision,
  pageIndex,
  pageCount,
  resourceGeneration,
  capability,
  reportError,
}: UsePdfPageOcrOptions) {
  const requestGenerationRef = useRef(0);
  const manualAbortControllerRef = useRef<AbortController | null>(null);
  const manualRequestTargetKeyRef = useRef<string | null>(null);
  const targetKeyRef = useRef<string | null>(null);
  const [status, setStatus] = useState<PdfPageOcrStatus>("missing");
  const [result, setResult] = useState<ContentOcrResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const available = capability?.available !== false;
  const targetKey =
    sourceId && documentRevision && pageCount > 0
      ? `${resourceGeneration}:${sourceId}:${documentRevision}:${pageIndex}`
      : null;

  useLayoutEffect(() => {
    targetKeyRef.current = targetKey;
    manualAbortControllerRef.current?.abort();
    manualAbortControllerRef.current = null;
    return () => {
      manualAbortControllerRef.current?.abort();
      manualAbortControllerRef.current = null;
    };
  }, [targetKey]);

  useEffect(() => {
    if (manualRequestTargetKeyRef.current === targetKey) return;
    manualRequestTargetKeyRef.current = null;
    setResult(null);
    setMessage(null);
    if (!sourceId || !documentRevision || !targetKey || pageCount <= 0) {
      setStatus("missing");
      return;
    }
    if (!available) {
      setStatus("unavailable");
      setMessage(capability?.reason || "OCR is unavailable.");
      return;
    }

    const requestTargetKey = targetKey;
    const requestGeneration = ++requestGenerationRef.current;
    const abortController = new AbortController();
    setStatus("checking");
    void waitForPdfOcrTerminal(sourceId, pageIndex, documentRevision, {
      signal: abortController.signal,
      onStatus: () => setStatus("scanning"),
    })
      .then((response) => {
        if (
          abortController.signal.aborted ||
          requestGenerationRef.current !== requestGeneration ||
          targetKeyRef.current !== requestTargetKey
        )
          return;
        if (
          (response.status === "ready" || response.status === "no_text") &&
          response.result?.document_revision !== documentRevision
        ) {
          const details = reportError(revisionMismatchError, {
            operation: "ocr_status",
            fallbackMessage: "OCR result revision changed.",
            fatal: false,
          });
          setStatus("failed");
          setMessage(details.message);
          return;
        }
        const nextStatus: PdfPageOcrStatus =
          response.status === "ready" || response.status === "no_text"
            ? response.status
            : response.status === "queued" || response.status === "scanning"
              ? "scanning"
              : response.status === "failed"
                ? "failed"
                : response.status === "unavailable"
                  ? "unavailable"
                  : "missing";
        setStatus(nextStatus);
        setResult(response.result ?? null);
        setMessage(
          nextStatus === "no_text"
            ? "No text was found on this page."
            : nextStatus === "failed"
              ? "OCR failed for this page."
              : nextStatus === "unavailable"
                ? "OCR is unavailable."
                : null,
        );
      })
      .catch((statusError) => {
        if (
          abortController.signal.aborted ||
          requestGenerationRef.current !== requestGeneration ||
          targetKeyRef.current !== requestTargetKey
        )
          return;
        const details = reportError(statusError, {
          operation: "ocr_status",
          fallbackMessage: "Could not check OCR status.",
          fatal: false,
        });
        setStatus(
          details.code === "ocr_unavailable" ? "unavailable" : "failed",
        );
        setMessage(details.message);
      });

    return () => abortController.abort();
  }, [
    available,
    capability?.reason,
    documentRevision,
    pageCount,
    pageIndex,
    reportError,
    sourceId,
    targetKey,
  ]);

  const scanCurrentPage = useCallback(async () => {
    const requestTargetKey = targetKey;
    if (
      !sourceId ||
      !documentRevision ||
      !requestTargetKey ||
      !available ||
      status === "scanning"
    ) {
      return;
    }
    manualRequestTargetKeyRef.current = requestTargetKey;
    const requestGeneration = ++requestGenerationRef.current;
    const abortController = new AbortController();
    manualAbortControllerRef.current?.abort();
    manualAbortControllerRef.current = abortController;
    setStatus("scanning");
    setResult(null);
    setMessage(null);
    try {
      let response = await scanPdfOcrPage(
        sourceId,
        pageIndex,
        documentRevision,
        { signal: abortController.signal },
      );
      if (response.status === "queued" || response.status === "scanning") {
        response = await waitForPdfOcrTerminal(
          sourceId,
          pageIndex,
          documentRevision,
          { signal: abortController.signal },
        );
      }
      if (
        requestGenerationRef.current !== requestGeneration ||
        targetKeyRef.current !== requestTargetKey
      )
        return;
      if (response.status === "ready" || response.status === "no_text") {
        if (response.result?.document_revision !== documentRevision) {
          const details = reportError(revisionMismatchError, {
            operation: "ocr_scan",
            fallbackMessage: "OCR result revision changed.",
            fatal: false,
          });
          setStatus("failed");
          setMessage(details.message);
          return;
        }
        setStatus(response.status);
        setResult(response.result);
        setMessage(
          response.status === "no_text"
            ? "No text was found on this page."
            : null,
        );
        return;
      }
      if (response.status === "queued" || response.status === "scanning") {
        setStatus("scanning");
        setMessage("OCR is still processing this page.");
        return;
      }
      const unavailable = response.status === "unavailable";
      setStatus(unavailable ? "unavailable" : "failed");
      setMessage(
        unavailable ? "OCR is unavailable." : "OCR failed for this page.",
      );
    } catch (scanError) {
      if (
        abortController.signal.aborted ||
        requestGenerationRef.current !== requestGeneration ||
        targetKeyRef.current !== requestTargetKey
      )
        return;
      const details = reportError(scanError, {
        operation: "ocr_scan",
        fallbackMessage: "OCR failed for this page.",
        fatal: false,
      });
      setStatus(details.code === "ocr_unavailable" ? "unavailable" : "failed");
      setMessage(details.message);
    } finally {
      if (manualAbortControllerRef.current === abortController) {
        manualAbortControllerRef.current = null;
      }
    }
  }, [
    available,
    documentRevision,
    pageIndex,
    reportError,
    sourceId,
    status,
    targetKey,
  ]);

  const statusLabel =
    message ??
    (status === "ready"
      ? "OCR text is ready. Tap a text region to look it up."
      : status === "scanning"
        ? "OCR is scanning the current page."
        : null);

  return {
    data: { available, result, status, statusLabel },
    actions: { scanCurrentPage },
  };
}
