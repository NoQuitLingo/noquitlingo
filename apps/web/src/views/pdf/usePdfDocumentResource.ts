import { useCallback, useEffect, useState } from "react";

import type { PdfLoadPolicy } from "../../api/pdf";
import type { PdfDocumentProxyLike } from "./PdfJsPage";
import { destroyPdfDocument, loadPdfDocument } from "./pdfDocumentLoader";

type UsePdfDocumentResourceOptions = {
  sourceId: string | null;
  documentAssetPath: string | null | undefined;
  documentRevision?: string | null;
  loadPolicy?: PdfLoadPolicy | null;
};

export const usePdfDocumentResource = ({
  sourceId,
  documentAssetPath,
  documentRevision,
  loadPolicy,
}: UsePdfDocumentResourceOptions) => {
  const [pdfDocument, setPdfDocument] = useState<PdfDocumentProxyLike | null>(
    null,
  );
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

  const reportPdfRenderError = useCallback((renderError: unknown) => {
    setPdfLoadError(
      renderError instanceof Error
        ? renderError.message
        : "PDF page render failed.",
    );
  }, []);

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
      loadPolicy,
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
      })
      .catch((loadError) => {
        if (!cancelled && !abortController.signal.aborted) {
          setPdfDocument(null);
          setPdfLoadError(
            loadError instanceof Error
              ? loadError.message
              : "PDF.js document load failed.",
          );
          console.error(
            "[PdfReaderView] Failed to load PDF.js document:",
            loadError,
          );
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
          console.warn(
            "[PdfReaderView] Failed to destroy PDF.js document:",
            destroyError,
          );
        });
    };
  }, [documentAssetPath, documentRevision, loadPolicy, sourceId]);

  return { pdfDocument, pdfLoadError, reportPdfRenderError };
};
