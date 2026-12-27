import { useCallback, useEffect, useState } from "react";
import type { CacheDenialReason } from "@noquitlingo/shared/client-cache";

import type { PdfLoadPolicy } from "../../api/pdf";
import type { PdfDocumentProxyLike } from "./PdfJsPage";
import { destroyPdfDocument, loadPdfDocument } from "./pdfDocumentLoader";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

type UsePdfDocumentResourceOptions = {
  sourceId: string | null;
  scopeKey?: string | null;
  offline?: boolean;
  retryGeneration?: number;
  takeReconnectRetry?: (
    signal: AbortSignal,
  ) => ((error: unknown) => void) | undefined;
  documentAssetPath: string | null | undefined;
  documentRevision?: string | null;
  deliveryUrl?: string | null;
  loadPolicy?: PdfLoadPolicy | null;
  onAccessDenied?: (reason: CacheDenialReason) => void | Promise<void>;
};

export const usePdfDocumentResource = ({
  sourceId,
  scopeKey,
  offline,
  retryGeneration,
  takeReconnectRetry,
  documentAssetPath,
  documentRevision,
  deliveryUrl,
  loadPolicy,
  onAccessDenied,
}: UsePdfDocumentResourceOptions) => {
  const loadPolicyJson = JSON.stringify(loadPolicy ?? null);
  const identity = JSON.stringify([
    scopeKey,
    offline,
    retryGeneration,
    sourceId,
    documentAssetPath,
    documentRevision,
    deliveryUrl,
    loadPolicyJson,
  ]);
  const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
  const [failureIdentity, setFailureIdentity] = useState<string | null>(null);
  const [pdfDocument, setPdfDocument] = useState<PdfDocumentProxyLike | null>(
    null,
  );
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

  const [unreachable, setUnreachable] = useState(false);
  const [denied, setDenied] = useState(false);
  const classifyFailure = useCallback(
    (error: unknown, render = false) => {
      const status = (error as { status?: number } | null)?.status;
      const denial =
        status === 401
          ? "unauthorized"
          : status === 403
            ? "forbidden"
            : status === 404 || status === 410
              ? "not-found"
              : status === 409
                ? "revision-changed"
                : null;
      setDenied(Boolean(denial));
      if (denial) void onAccessDenied?.(denial);
      setUnreachable(
        error instanceof TypeError ||
          (!status && !render) ||
          (status !== undefined && status >= 500),
      );
    },
    [onAccessDenied],
  );
  const reportPdfRenderError = useCallback(
    (renderError: unknown) => {
      reportWebActionFailure(renderError, {
        operation: "pdf.page.render",
        severity: "warning",
      });
      setPdfLoadError("PDF rendering unavailable.");
      setFailureIdentity(identity);
      classifyFailure(renderError, true);
    },
    [classifyFailure, identity],
  );

  useEffect(() => {
    if (!sourceId || !documentAssetPath || offline) return;

    let cancelled = false;
    let loadedDocument: PdfDocumentProxyLike | null = null;
    const abortController = new AbortController();
    const retryReconnect = takeReconnectRetry?.(abortController.signal);
    setPdfLoadError(null);
    setDenied(false);
    setUnreachable(false);
    setPdfDocument(null);

    loadPdfDocument(sourceId, documentAssetPath, {
      signal: abortController.signal,
      documentRevision,
      deliveryUrl,
      loadPolicy: JSON.parse(loadPolicyJson) as PdfLoadPolicy | null,
    })
      .then((documentProxy) => {
        const nextDocument = documentProxy as unknown as PdfDocumentProxyLike;
        loadedDocument = nextDocument;
        if (cancelled) {
          void Promise.resolve()
            .then(() => destroyPdfDocument(nextDocument))
            .catch(() => undefined);
          loadedDocument = null;
          return;
        }
        setPdfDocument(nextDocument);
        setLoadedIdentity(identity);
      })
      .catch((loadError) => {
        if (!cancelled && !abortController.signal.aborted) {
          setPdfDocument(null);
          setPdfLoadError("PDF rendering unavailable.");
          setFailureIdentity(identity);
          classifyFailure(loadError);
          retryReconnect?.(loadError);
          reportWebActionFailure(loadError, {
            operation: "pdf.document.render_load",
            severity: "warning",
          });
        }
      });

    return () => {
      cancelled = true;
      abortController.abort();
      const documentToDestroy = loadedDocument;
      loadedDocument = null;
      void Promise.resolve()
        .then(() => destroyPdfDocument(documentToDestroy))
        .catch((destroyError) => {
          reportWebActionFailure(destroyError, {
            operation: "pdf.document.destroy",
            severity: "warning",
          });
        });
    };
  }, [
    documentAssetPath,
    documentRevision,
    deliveryUrl,
    loadPolicyJson,
    sourceId,
    identity,
    offline,
    classifyFailure,
    takeReconnectRetry,
  ]);

  const documentError = failureIdentity === identity ? pdfLoadError : null;
  return {
    pdfDocument:
      loadedIdentity === identity && !documentError && documentAssetPath
        ? pdfDocument
        : null,
    pdfLoadError: documentError,
    documentDenied: Boolean(documentError && denied),
    documentUnreachable: Boolean(documentError && unreachable),
    reportPdfRenderError,
  };
};
