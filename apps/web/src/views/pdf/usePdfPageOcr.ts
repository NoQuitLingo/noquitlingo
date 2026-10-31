import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

import { useUsageCapabilities } from "@lumoralingo/shared";
import type { ContentOcrResult, ContentOcrResponse } from "../../api/comic";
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
  const usage = useUsageCapabilities();
  const usageRef = useRef(usage);
  useEffect(() => {
    usageRef.current = usage;
  }, [usage]);
  const requestGenerationRef = useRef(0);
  const manualAbortControllerRef = useRef<AbortController | null>(null);
  const manualRequestTargetKeyRef = useRef<string | null>(null);
  const targetKeyRef = useRef<string | null>(null);
  const [status, setStatus] = useState<PdfPageOcrStatus>("missing");
  const [result, setResult] = useState<ContentOcrResult | null>(null);
  const [message, setMessage] = useState<MessageDescriptor | null>(null);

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
    const requestTargetKey = targetKey;
    const requestGeneration = ++requestGenerationRef.current;
    const abortController = new AbortController();
    setStatus("checking");
    const applyResponse = (response: ContentOcrResponse) => {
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
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.ocrResultChanged",
          ),
          fatal: false,
        });
        setStatus("failed");
        setMessage(details.messageDescriptor);
        return;
      }
      const nextStatus: PdfPageOcrStatus =
        response.status === "ready" || response.status === "no_text"
          ? response.status
          : response.status === "queued" || response.status === "scanning"
            ? "scanning"
            : response.status === "failed"
              ? "failed"
              : response.status === "unavailable" || !available
                ? "unavailable"
                : "missing";
      setStatus(nextStatus);
      setResult(response.result ?? null);
      setMessage(
        nextStatus === "no_text"
          ? describeMessage("content:pdf.ocrNoTextMessage")
          : nextStatus === "failed"
            ? describeMessage("content:pdf.ocrPageFailed")
            : nextStatus === "unavailable"
              ? describeMessage("content:pdf.ocrUnavailableMessage")
              : null,
      );
    };
    void waitForPdfOcrTerminal(sourceId, pageIndex, documentRevision, {
      signal: abortController.signal,
      onCached: applyResponse,
      onStatus: () => {
        if (
          abortController.signal.aborted ||
          requestGenerationRef.current !== requestGeneration ||
          targetKeyRef.current !== requestTargetKey
        )
          return;
        setResult(null);
        setStatus("scanning");
      },
    })
      .then(applyResponse)
      .catch((statusError) => {
        if (
          abortController.signal.aborted ||
          requestGenerationRef.current !== requestGeneration ||
          targetKeyRef.current !== requestTargetKey
        )
          return;
        setResult(null);
        const details = reportError(statusError, {
          operation: "ocr_status",
          fallbackMessageDescriptor: describeMessage(
            "content:pdf.ocrCheckFailed",
          ),
          fatal: false,
        });
        setStatus(
          details.code === "ocr_unavailable" ? "unavailable" : "failed",
        );
        setMessage(details.messageDescriptor);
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
      !usageRef.current.canGenerate("ocr") ||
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
            fallbackMessageDescriptor: describeMessage(
              "content:pdf.ocrResultChanged",
            ),
            fatal: false,
          });
          setStatus("failed");
          setMessage(details.messageDescriptor);
          return;
        }
        setStatus(response.status);
        setResult(response.result);
        setMessage(
          response.status === "no_text"
            ? describeMessage("content:pdf.ocrNoTextMessage")
            : null,
        );
        return;
      }
      if (response.status === "queued" || response.status === "scanning") {
        setStatus("scanning");
        setMessage(describeMessage("content:pdf.ocrProcessing"));
        return;
      }
      const unavailable = response.status === "unavailable";
      setStatus(unavailable ? "unavailable" : "failed");
      setMessage(
        describeMessage(
          unavailable
            ? "content:pdf.ocrUnavailableMessage"
            : "content:pdf.ocrPageFailed",
        ),
      );
    } catch (scanError) {
      if (
        abortController.signal.aborted ||
        requestGenerationRef.current !== requestGeneration ||
        targetKeyRef.current !== requestTargetKey
      )
        return;
      usageRef.current.reportFailure("ocr", scanError);
      const details = reportError(scanError, {
        operation: "ocr_scan",
        fallbackMessageDescriptor: describeMessage("content:pdf.ocrPageFailed"),
        fatal: false,
      });
      setStatus(details.code === "ocr_unavailable" ? "unavailable" : "failed");
      setMessage(details.messageDescriptor);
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
      ? describeMessage("content:pdf.ocrReadyMessage")
      : status === "scanning"
        ? describeMessage("content:pdf.ocrScanningMessage")
        : null);

  return {
    data: {
      available: available && usage.canGenerate("ocr"),
      result,
      status,
      statusLabel,
    },
    actions: { scanCurrentPage },
  };
}
