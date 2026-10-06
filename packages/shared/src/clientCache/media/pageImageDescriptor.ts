import { isExactDocumentRevision } from "../resources/pdfManifest";

/** Retention identity for an admitted direct page response. */
export function pageImageRetentionKey(
  input: string,
  backend: string,
): string | undefined {
  const descriptor = createPageImageDescriptor(input, backend);
  if (!descriptor) return undefined;
  const [, source, path, revision] = JSON.parse(descriptor) as string[];
  return `page-image/${encodeURIComponent(source)}/${encodeURIComponent(path)}/${revision}`;
}

/** Full-page raster identity. Only our exact-revision backend page endpoint is
 * eligible; this is not a general signed-URL or document download cache. */
export function createPageImageDescriptor(
  input: string,
  backend: string,
): string | null {
  try {
    const base = new URL(backend.endsWith("/") ? backend : `${backend}/`);
    const url = new URL(input, base);
    if (
      input.length > 8192 ||
      url.username ||
      url.password ||
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== base.origin ||
      url.pathname !== `${base.pathname.replace(/\/+$/, "")}/api/content/asset`
    )
      return null;
    const allowed = new Set([
      "source_id",
      "path",
      "document_revision",
      "token",
      "access_token",
      "retry",
      "local_profile",
      "local_profile_id",
      "_auth",
    ]);
    for (const key of url.searchParams.keys()) {
      if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1)
        return null;
    }
    const source = url.searchParams.get("source_id");
    const path = url.searchParams.get("path");
    const revision = url.searchParams.get("document_revision");
    if (
      !source ||
      source.length > 2048 ||
      !/^(?:pdf|comic):[^\s\u0000-\u001f]+$/.test(source) ||
      !path ||
      !/^pages\/(?:0|[1-9]\d*)$/.test(path) ||
      !Number.isSafeInteger(Number(path.slice(6))) ||
      !isExactDocumentRevision(revision)
    )
      return null;
    return JSON.stringify(["page-image-v1", source, path, revision]);
  } catch {
    return null;
  }
}
