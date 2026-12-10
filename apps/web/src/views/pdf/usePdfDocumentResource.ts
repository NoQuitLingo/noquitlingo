import { useCallback, useEffect, useState } from "react";

import type { PdfLoadPolicy } from "../../api/pdf";
import type { PdfDocumentProxyLike } from "./PdfJsPage";
import { destroyPdfDocument, loadPdfDocument } from "./pdfDocumentLoader";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";

type UsePdfDocumentResourceOptions = {
  sourceId: string | null;
  scopeKey?: string | null;
  documentAssetPath: string | null | undefined;
  documentRevision?: string | null;
  deliveryUrl?: string | null;
  loadPolicy?: PdfLoadPolicy | null;
  onAccessDenied?: (
    reason: "unauthorized" | "forbidden" | "not-found",
  ) => void | Promise<void>;
};

export const usePdfDocumentResource = ({
  sourceId,
  scopeKey,
  documentAssetPath,
  documentRevision,
  deliveryUrl,
  loadPolicy,
  onAccessDenied,
}: UsePdfDocumentResourceOptions) => {
  const loadPolicyJson = JSON.stringify(loadPolicy ?? null);
  const identity = JSON.stringify([
    scopeKey,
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

  const reportPdfRenderError = useCallback(
    (renderError: unknown) => {
      reportWebActionFailure(renderError, {
        operation: "pdf.page.render",
        severity: "warning",
      });
      setPdfLoadError("PDF rendering unavailable.");
      setFailureIdentity(identity);
    },
    [identity],
  );

  useEffect(() => {
    if (!sourceId || !documentAssetPath) return;

    let cancelled = false;
    let loadedDocument: PdfDocumentProxyLike | null = null;
    const abortController = new AbortController();
    setPdfLoadError(null);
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
          const status = (loadError as { status?: unknown } | null)?.status;
          const denial =
            status === 401
              ? "unauthorized"
              : status === 403
                ? "forbidden"
                : status === 404 || status === 410
                  ? "not-found"
                  : null;
          if (denial && onAccessDenied)
            void Promise.resolve()
              .then(() => {
                if (!cancelled && !abortController.signal.aborted)
                  return onAccessDenied(denial);
              })
              .catch(() => undefined);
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
    onAccessDenied,
  ]);

  const documentError = failureIdentity === identity ? pdfLoadError : null;
  return {
    pdfDocument:
      loadedIdentity === identity && !documentError && documentAssetPath
        ? pdfDocument
        : null,
    pdfLoadError: documentError,
    reportPdfRenderError,
  };
};
