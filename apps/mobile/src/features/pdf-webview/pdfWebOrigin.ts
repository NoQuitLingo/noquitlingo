import type { PdfReaderSession } from "@noquitlingo/shared/pdf-reader";

/** WebView.loadDataWithBaseURL / WKWebView.loadHTMLString give local HTML a
 * logical location. Never pass this as a URI or navigate to the hosted route.
 * The path preserves nativePdfSession's independent document check; the full
 * deployment prefix remains in the immutable backend and account scope. */
export function pdfReaderBaseUrl(session: PdfReaderSession, itemId: string) {
  const origin = new URL(session.baseUrl).origin;
  if (
    !itemId ||
    itemId === "." ||
    itemId === ".." ||
    `pdf:${itemId}:0` !== session.sourceId
  )
    return "";
  return `${origin}/mobile-pdf/${encodeURIComponent(itemId)}`;
}

// The random lifetime marker belongs only to this authenticated copy of the
// local shell, not any next document at the same logical location.
export function pdfReaderDocumentGuard(session: PdfReaderSession) {
  const itemId = session.sourceId.slice(4, -2);
  return `window === window.top && location.href.split('#')[0] === ${JSON.stringify(pdfReaderBaseUrl(session, itemId))} && document.getElementById('root')?.dataset.pdfHost === ${JSON.stringify(session.id)}`;
}
