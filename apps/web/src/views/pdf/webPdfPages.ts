import { createPageImageDescriptor } from "@noquitlingo/shared/client-cache";
import {
  schedulePdfPageCache,
  type PdfPreviewPage,
} from "@noquitlingo/shared/pdf-reader";
import { getLocalDataRuntime } from "@noquitlingo/shared/pdf-annotations";
import { getWebClientCache, getWebMediaCache } from "../../lib/webClientCache";
import { createWebImageResource } from "../../lib/webImageResource";
import { resolveBackendOrigin } from "../../utils/backendEndpoint";
import { buildContentAssetUrl } from "../../utils/mediaUrl";

function pageResource(sourceId: string, revision: string, pageIndex: number) {
  const backend = resolveBackendOrigin();
  const url = buildContentAssetUrl(sourceId, `pages/${pageIndex}`, {
    documentRevision: revision,
  });
  return createPageImageDescriptor(url, backend)
    ? createWebImageResource(url, backend)
    : Promise.resolve(null);
}

export function prepareWebPdfPages(
  scope: string,
  sourceId: string,
  page: PdfPreviewPage,
) {
  const cache = getWebClientCache();
  const images = getWebMediaCache();
  const admission = images.getAdmission();
  const connection = (
    navigator as Navigator & {
      connection?: EventTarget & { type?: string; saveData?: boolean };
    }
  ).connection;
  const wifi = new AbortController();
  const changed = () => wifi.abort();
  connection?.addEventListener("change", changed);
  const cancel = schedulePdfPageCache(page, {
    images,
    resource: ({ revision, pageIndex }) =>
      pageResource(sourceId, revision, pageIndex),
    canAcquire: () =>
      navigator.onLine !== false &&
      document.visibilityState !== "hidden" &&
      images.getAdmission() === admission &&
      admission.scope === scope &&
      cache.canRestoreScope(scope) &&
      (getLocalDataRuntime(cache)?.canSynchronize() ?? true),
    wifiSignal: () =>
      connection?.type === "wifi" && !connection.saveData
        ? wifi.signal
        : undefined,
  });
  const unsubscribe = images.subscribe((change) => {
    if (change.kind === "scope" || change.scope === scope) cancel();
  });
  return () => {
    cancel();
    unsubscribe();
    connection?.removeEventListener("change", changed);
  };
}

export async function readWebPdfPage(
  scope: string,
  sourceId: string,
  revision: string,
  index: number,
  signal: AbortSignal,
  withdraw: () => void,
) {
  const cache = getWebClientCache();
  const images = getWebMediaCache();
  const admission = images.getAdmission();
  if (admission.scope !== scope || !cache.canRestoreScope(scope)) return null;
  const resource = await pageResource(sourceId, revision, index);
  if (!resource || signal.aborted || images.getAdmission() !== admission)
    return null;
  const unsubscribe = images.subscribe((change) => {
    if (
      change.kind === "scope" ||
      (change.scope === scope && (!change.key || change.key === resource.key))
    )
      withdraw();
  });
  signal.addEventListener("abort", unsubscribe, { once: true });
  const { file } = await images.read(resource, { cacheOnly: true, signal });
  if (
    signal.aborted ||
    images.getAdmission() !== admission ||
    !cache.canRestoreScope(scope)
  ) {
    file?.release();
    return null;
  }
  return file;
}
