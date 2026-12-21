import { isExactDocumentRevision } from "@lumoralingo/shared/client-cache";
import type { PdfReaderSession } from "@lumoralingo/shared/pdf-reader";

function permitted(session: PdfReaderSession, url: URL, init: RequestInit) {
  const prefix = `${session.baseUrl}/api/content/`;
  if (!url.href.startsWith(prefix) || url.hash || url.username || url.password)
    return false;
  const path = url.href.slice(prefix.length).split("?")[0];
  const method = init.method?.toUpperCase() ?? "GET";
  if (method === "POST") {
    if (
      (path !== "progress/sync" && path !== "ocr/scan") ||
      url.search ||
      typeof init.body !== "string"
    )
      return false;
    const body = JSON.parse(init.body);
    return (
      body?.source_id === session.sourceId &&
      isExactDocumentRevision(body.document_revision) &&
      (path === "ocr/scan"
        ? body.target?.kind === "page"
        : body.source_type === "pdf")
    );
  }
  if (method !== "GET" && !(method === "HEAD" && path === "asset"))
    return false;
  const params = url.searchParams;
  if (params.get("source_id") !== session.sourceId) return false;
  const only = (...keys: string[]) =>
    Array.from(params.keys()).every(
      (key) =>
        params.getAll(key).length === 1 &&
        (key === "source_id" || keys.includes(key)),
    );
  if (path === "local-manifest") return only();
  if (!isExactDocumentRevision(params.get("document_revision"))) return false;
  switch (path) {
    case "asset":
      return (
        only("path", "document_revision") && params.get("path") === "document"
      );
    case "progress":
      return (
        only("source_type", "document_revision") &&
        params.get("source_type") === "pdf"
      );
    case "bundle":
      return (
        only(
          "document_revision",
          "include_text_layer",
          "text_layer_min_page",
          "text_layer_max_page",
        ) && params.get("include_text_layer") === "true"
      );
    case "ocr":
      return (
        only(
          "document_revision",
          "target_kind",
          "target_id",
          "retained_result",
        ) && params.get("target_kind") === "page"
      );
    default:
      return false;
  }
}

/** AuthService owns credentials, expiry, one correlated renewal, cancellation
 * and mutation events. Annotations use the native SQLite/replay port only. */
export function bundledPdfFetch(
  session: PdfReaderSession,
  current: () => boolean,
  send: typeof fetch,
): typeof fetch {
  return async (input, init = {}) => {
    if (
      !current() ||
      typeof input !== "string" ||
      !/^Bearer \S+$/i.test(
        new Headers(init.headers).get("Authorization") ?? "",
      ) ||
      !permitted(session, new URL(input), init)
    )
      throw new TypeError("Blocked PDF request");
    const response = await send(input, {
      ...init,
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
    if (!current()) {
      void response.body?.cancel().catch(() => undefined);
      throw new DOMException("PDF reader retired", "AbortError");
    }
    return response;
  };
}
