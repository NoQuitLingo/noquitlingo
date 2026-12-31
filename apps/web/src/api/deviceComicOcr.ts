import {
  ApiError,
  authService,
  runWithRequestDeadline,
  type ContentOcrResponse,
} from "@noquitlingo/api";
import {
  CacheReadError,
  comicManifestResource,
  cacheReadErrorForStatus,
  readBoundedImageBytes,
  sniffCachedImage,
  fetchConditionalImage,
  isExactDocumentRevision,
  ocrLanguageHint,
  PAGE_IMAGE_CACHE_LIMITS,
  projectPageOcrResponse,
  type ComicManifest,
} from "@noquitlingo/shared/client-cache";
import {
  getClientCapabilitiesSnapshot,
  watchClientOffer,
} from "@noquitlingo/shared/client-policy";
import { authFetch } from "./auth";
import { getWebClientCache, getWebMediaCache } from "../lib/webClientCache";
import { createWebImageResource } from "../lib/webImageResource";
import { resolveBackendOrigin } from "../utils/backendEndpoint";
import {
  buildContentImageUrl,
  comicOriginalPagePath,
  isOriginalImageDeliverySource,
} from "../utils/mediaUrl";
import {
  comicOcrProvider,
  comicResumeKey,
  subscribeComicOcrProvider,
} from "../utils/deviceComicOcr";
import type { ComicOcrPage } from "../../../desktop/src/shared/comicOcr";

export class OriginalPageUnavailable extends Error {}
export class ComicModelMissing extends Error {}

const retired = () => new DOMException("Comic scan retired", "AbortError");

export function devicePage(
  scope: string,
  manifest: ComicManifest,
  pageIndex: number,
): ComicOcrPage {
  const { metadata, id: sourceId } = manifest;
  const ref = metadata.page_refs[pageIndex];
  if (
    !/^comic:.+:0$/.test(sourceId) ||
    !isExactDocumentRevision(metadata.document_revision) ||
    !Number.isSafeInteger(pageIndex) ||
    ref?.index !== pageIndex ||
    ref.asset_path !== `pages/${pageIndex}`
  )
    throw retired();
  return {
    scope,
    sourceId,
    pageIndex,
    documentRevision: metadata.document_revision,
    languageHint: ocrLanguageHint(metadata),
  };
}

// One controller spans original acquisition and native work. Re-entering the
// same account must never revive an old scan after a scope change.
export function openDeviceComicScan(
  scope: string,
  controller: AbortController,
) {
  const cache = getWebClientCache();
  const admission = cache.getAdmission();
  const current = authService.captureLocalAdmissionGuard();
  const abort = () => controller.abort();
  const restricted = () =>
    getClientCapabilitiesSnapshot()?.features.ocr?.state === "locked";
  const check = () => {
    if (
      controller.signal.aborted ||
      !current() ||
      admission !== cache.getAdmission() ||
      admission.scope !== scope ||
      authService.getSessionScope() !== scope ||
      restricted() ||
      comicOcrProvider(scope) !== "device"
    )
      throw retired();
  };
  check();
  const unsubscribe = cache.subscribe((event) => {
    if (
      event.kind === "scope" ||
      (event.scope === scope &&
        event.mode !== "refresh" &&
        (!event.domains || event.domains.includes("visual-content")))
    )
      abort();
  });
  const retire = authService.subscribeRuntimeRetirement(() => {
    if (!current()) abort();
  });
  const unwatch = watchClientOffer(
    (offer) => offer.features.ocr?.state !== "locked",
    abort,
  );
  const unsubscribeMode = subscribeComicOcrProvider(() => {
    if (comicOcrProvider(scope) !== "device") abort();
  });
  return {
    check,
    close() {
      unsubscribe();
      retire();
      unwatch();
      unsubscribeMode();
    },
  };
}

async function admittedApi(scope: string, signal: AbortSignal) {
  const api = window.noQuitLingoDesktop?.comicOcr;
  const current = authService.captureLocalAdmissionGuard();
  if (
    !api ||
    !(await authService.getVerifiedLocalSubject(scope, signal)) ||
    !current() ||
    signal.aborted ||
    comicOcrProvider(scope) !== "device"
  )
    throw retired();
  return api;
}

// A locator is not admission. Require the current owner's cached manifest and
// a completed native result for that exact revision before mounting a reader.
export async function restoreSavedDeviceComic(
  scope: string,
  requestedSource: string | undefined,
  signal: AbortSignal,
) {
  const cache = getWebClientCache();
  const admission = cache.getAdmission();
  if (admission.scope !== scope) return null;
  const locator = JSON.parse(
    window.localStorage.getItem(comicResumeKey(scope)) ?? "null",
  );
  const sourceId: unknown = requestedSource ?? locator?.sourceId;
  if (
    typeof sourceId !== "string" ||
    !/^comic:[^:/\\\s]{1,256}:0$/.test(sourceId)
  )
    return null;
  const pageIndex = locator?.sourceId === sourceId ? locator.pageIndex : 0;
  const { data } = await cache.read(
    comicManifestResource(authFetch, sourceId, "en-US"),
    { cacheOnly: true, signal },
  );
  const page = devicePage(scope, data, pageIndex);
  if (
    !(await readDeviceComicPage(page, signal)) ||
    cache.getAdmission() !== admission
  )
    return null;
  return {
    itemId: sourceId.slice("comic:".length, -2),
    title: data.title,
    revision: page.documentRevision,
  };
}

export async function deviceComicManifest(
  sourceId: string,
  signal: AbortSignal,
) {
  const cache = getWebClientCache();
  const resource = comicManifestResource(authFetch, sourceId, "en-US");
  try {
    return (await cache.read(resource, { cacheOnly: true, signal })).data;
  } catch (error) {
    if (
      !(error instanceof CacheReadError) ||
      error.code !== "unavailable" ||
      signal.aborted
    )
      throw error;
    return (await cache.read(resource, { signal })).data;
  }
}

// Never pass a display page to the helper. Only explicitly advertised original
// leases and the authenticated exact-byte representation qualify.
async function originalBytes(
  page: ComicOcrPage,
  manifest: ComicManifest,
  signal: AbortSignal,
) {
  const { sourceId, documentRevision, pageIndex } = page;
  const path = manifest.metadata.page_refs[pageIndex].asset_path;
  const local = authService.captureLocalAdmissionGuard();
  const uri = buildContentImageUrl(sourceId, path, {
    kind: "comic",
    documentRevision,
    imageDeliveryUrls: manifest.metadata.image_delivery_urls,
    accessTokenFallback: "never",
  });
  if (isOriginalImageDeliverySource(uri)) {
    const resource = await createWebImageResource(uri, resolveBackendOrigin());
    if (!local() || signal.aborted) throw retired();
    if (resource) {
      const { file } = await getWebMediaCache().read(resource, {
        cacheOnly: true,
        signal,
      });
      if (file) {
        try {
          if (!local() || signal.aborted) throw retired();
          if (
            !file.uri.startsWith("noquitlingo-cover://image/") &&
            !file.uri.startsWith("blob:")
          )
            throw new OriginalPageUnavailable();
          const image = await fetchConditionalImage({
            validators: {},
            signal,
            limits: PAGE_IMAGE_CACHE_LIMITS,
            request: (init) =>
              fetch(file.uri, {
                ...init,
                credentials: "omit",
                redirect: "error",
              }),
          });
          if (
            image.status === "modified" &&
            image.bytes.byteLength === file.bytes
          )
            return image.bytes;
          throw new OriginalPageUnavailable();
        } finally {
          file.release();
        }
      }
    }
  }
  if (!local() || signal.aborted) throw retired();
  const current = authService.captureRuntimeGuard();
  const limits = {
    ...PAGE_IMAGE_CACHE_LIMITS,
    maxEntryBytes: 50 * 1024 * 1024,
  };
  return runWithRequestDeadline(
    async (requestSignal) => {
      const response = await authFetch(
        comicOriginalPagePath(sourceId, documentRevision, pageIndex),
        {
          signal: requestSignal,
          cache: "no-store",
          redirect: "error",
          referrerPolicy: "no-referrer",
        },
      );
      const size = response.headers.get("Content-Length");
      if (
        !current() ||
        requestSignal.aborted ||
        response.status !== 200 ||
        response.headers.get("X-Content-Original-Revision") !==
          documentRevision ||
        (size !== null &&
          (!/^\d+$/.test(size) ||
            Number(size) < 12 ||
            Number(size) > limits.maxEntryBytes))
      ) {
        await response.body?.cancel().catch(() => undefined);
        if (!current() || requestSignal.aborted) throw retired();
        throw response.status === 200
          ? new OriginalPageUnavailable()
          : cacheReadErrorForStatus(response.status);
      }
      const bytes = await readBoundedImageBytes(
        response,
        requestSignal,
        limits.maxEntryBytes,
      );
      if (!current()) throw retired();
      // BMP originals are supported by the native decoder but never enter the display cache.
      const mime =
        bytes[0] === 0x42 && bytes[1] === 0x4d
          ? "image/bmp"
          : sniffCachedImage(bytes, limits);
      const declared = response.headers
        .get("Content-Type")
        ?.split(";")[0]
        .trim()
        .toLowerCase();
      if (
        !mime ||
        mime === "image/avif" ||
        bytes.length < 12 ||
        bytes.length > limits.maxEntryBytes ||
        (size !== null && bytes.length !== Number(size)) ||
        (declared &&
          declared !== mime &&
          declared !== "application/octet-stream" &&
          !(declared === "image/jpg" && mime === "image/jpeg") &&
          !(declared === "image/x-ms-bmp" && mime === "image/bmp"))
      )
        throw new OriginalPageUnavailable();
      return bytes;
    },
    60_000,
    signal,
  );
}

function completed(response: ContentOcrResponse, page: ComicOcrPage) {
  const value = projectPageOcrResponse(response, page);
  if (!value.result || (value.status !== "ready" && value.status !== "no_text"))
    throw new Error("Incomplete OCR");
  return value;
}

export async function readDeviceComicPage(
  page: ComicOcrPage,
  signal: AbortSignal,
) {
  const current = authService.captureLocalAdmissionGuard();
  const api = await admittedApi(page.scope, signal);
  if (!current() || signal.aborted) throw retired();
  const result = await api.read(page);
  if (!current() || signal.aborted || comicOcrProvider(page.scope) !== "device")
    throw retired();
  return result ? completed(result, page) : null;
}

// Hold the slot from original acquisition through native completion. A page
// requested in the reader while a batch is active runs before its next page.
let active = false;
const waiting = new Set<() => void>();

async function reserveScan(signal: AbortSignal) {
  signal.throwIfAborted();
  if (!active) {
    active = true;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      waiting.delete(start);
      reject(retired());
    };
    const start = () => {
      signal.removeEventListener("abort", abort);
      waiting.delete(start);
      resolve();
    };
    waiting.add(start);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function scanDeviceComicPage(
  page: ComicOcrPage,
  manifest: ComicManifest,
  signal: AbortSignal,
  check: () => void,
) {
  await reserveScan(signal);
  try {
    return await runScan(page, manifest, signal, check);
  } finally {
    const next = waiting.values().next().value;
    if (next) next();
    else active = false;
  }
}

async function runScan(
  page: ComicOcrPage,
  manifest: ComicManifest,
  signal: AbortSignal,
  check: () => void,
) {
  check();
  const api = await admittedApi(page.scope, signal);
  check();
  let bytes: Uint8Array;
  try {
    bytes = await originalBytes(page, manifest, signal);
  } catch (error) {
    check();
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    if (error instanceof CacheReadError) {
      const status = {
        unauthorized: 401,
        forbidden: 403,
        "not-found": 404,
        "revision-changed": 409,
      } as const;
      if (Object.hasOwn(status, error.code))
        throw new ApiError(
          status[error.code as keyof typeof status],
          "Original unavailable",
        );
      if (error.code === "obsolete") throw retired();
    }
    throw new OriginalPageUnavailable();
  }
  check();
  const requestId = crypto.randomUUID();
  const cancel = () => {
    void api.cancel(requestId).catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await api.scan(page, requestId, bytes);
    check();
    return completed(result, page);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
