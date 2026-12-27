import * as pdfjsLib from "pdfjs-dist";
import { version as pdfjsVersion } from "pdfjs-dist/package.json";
import pdfWorkerUrl from "./pdfWorkerCompat.mjs?worker&url";

import { authService } from "@noquitlingo/api";
import { getAccessToken, subscribeAuthSessionScope } from "../../api/auth";
import { getDesktopLocalAuthRuntime } from "../../utils/desktopLocalAuthRuntime";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
  subscribeNativePdfSession,
} from "../../lib/nativePdfSession";
import {
  normalizePdfLoadPolicy,
  PdfDeliverySession,
  projectPdfDeliveryUrl,
  type PdfLoadPolicy,
} from "@noquitlingo/shared/pdf-reader";
import {
  buildContentAssetUrl,
  resolveBackendResourceUrl,
} from "../../utils/mediaUrl";

let workerConfigured = false;
let sessionWorker: pdfjsLib.PDFWorker | undefined;

declare global {
  interface Window {
    /** Static worker prepared by the Android APK shell, never a document. */
    noQuitLingoPdfWorker?: Promise<Worker | null>;
  }
}

export const PDFJS_MAX_IMAGE_PIXELS = 20_000_000;
export const PDFJS_CANVAS_MAX_AREA_BYTES = 80_000_000;
export const PDFJS_MOBILE_VERIFIED_FLAT_RANGE_CHUNK_SIZE = 16 * 1024;
// Same-origin public decoder code, never the authenticated document/backend URL.
// PDF.js also needs this base for its non-WASM fallback module imports.
const PDFJS_ROOT = `${import.meta.env.BASE_URL}pdfjs/${pdfjsVersion}/`;
export const PDFJS_WASM_URL = `${PDFJS_ROOT}wasm/`;
// Only the isolated Metro build defines this. Its worker resolves these names
// from its own immutable resource table, not from the virtual document origin.
const packaged = import.meta.env.MODE === "native-pdf";

type PromiseWithResolvers<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

const ensurePromiseWithResolvers = () => {
  const promiseConstructor = Promise as PromiseConstructor & {
    withResolvers?: <T>() => PromiseWithResolvers<T>;
    try?: <T, U extends unknown[]>(
      callback: (...args: U) => T | PromiseLike<T>,
      ...args: U
    ) => Promise<Awaited<T>>;
  };

  if (typeof promiseConstructor.withResolvers !== "function") {
    promiseConstructor.withResolvers = <T>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((nextResolve, nextReject) => {
        resolve = nextResolve;
        reject = nextReject;
      });
      return { promise, resolve, reject };
    };
  }

  if (typeof promiseConstructor.try !== "function") {
    promiseConstructor.try = <T, U extends unknown[]>(
      callback: (...args: U) => T | PromiseLike<T>,
      ...args: U
    ) =>
      new Promise<Awaited<T>>((resolve) =>
        resolve(callback(...args) as Awaited<T>),
      );
  }
};

const ensureUrlParse = () => {
  const urlConstructor = URL as typeof URL & {
    parse?: (url: string | URL, base?: string | URL) => URL | null;
  };
  if (typeof urlConstructor.parse === "function") return;

  urlConstructor.parse = (url, base) => {
    try {
      return new URL(url, base);
    } catch {
      return null;
    }
  };
};

const ensureUint8ArrayToHex = () => {
  const prototype = Uint8Array.prototype as Uint8Array & {
    toHex?: () => string;
  };
  if (typeof prototype.toHex === "function") return;

  Object.defineProperty(Uint8Array.prototype, "toHex", {
    value() {
      return Array.from(this as Uint8Array, (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    },
    configurable: true,
    writable: true,
  });
};

type InsertComputedMap<K, V> = Map<K, V> & {
  getOrInsertComputed?: (key: K, callback: (key: K) => V) => V;
};

type InsertComputedWeakMap<K extends object, V> = WeakMap<K, V> & {
  getOrInsertComputed?: (key: K, callback: (key: K) => V) => V;
};

const ensureGetOrInsertComputed = () => {
  const mapPrototype = Map.prototype as InsertComputedMap<unknown, unknown>;
  if (typeof mapPrototype.getOrInsertComputed !== "function") {
    Object.defineProperty(Map.prototype, "getOrInsertComputed", {
      value(key: unknown, callback: (key: unknown) => unknown) {
        if (this.has(key)) return this.get(key);
        const value = callback(key);
        this.set(key, value);
        return value;
      },
      configurable: true,
      writable: true,
    });
  }

  const weakMapPrototype = WeakMap.prototype as InsertComputedWeakMap<
    object,
    unknown
  >;
  if (typeof weakMapPrototype.getOrInsertComputed !== "function") {
    Object.defineProperty(WeakMap.prototype, "getOrInsertComputed", {
      value(key: object, callback: (key: object) => unknown) {
        if (this.has(key)) return this.get(key);
        const value = callback(key);
        this.set(key, value);
        return value;
      },
      configurable: true,
      writable: true,
    });
  }
};

const ensureMathSumPrecise = () => {
  const mathObject = Math as Math & {
    sumPrecise?: (values: Iterable<number>) => number;
  };
  if (typeof mathObject.sumPrecise === "function") return;

  mathObject.sumPrecise = (values) => {
    let sum = 0;
    for (const value of values) {
      sum += value;
    }
    return sum;
  };
};

const ensureArrayBufferTransferToFixedLength = () => {
  const prototype = ArrayBuffer.prototype as ArrayBuffer & {
    transferToFixedLength?: (newByteLength?: number) => ArrayBuffer;
  };
  if (typeof prototype.transferToFixedLength === "function") return;

  Object.defineProperty(ArrayBuffer.prototype, "transferToFixedLength", {
    value(newByteLength?: number) {
      const source = this as ArrayBuffer;
      const length = newByteLength ?? source.byteLength;
      const target = new ArrayBuffer(length);
      new Uint8Array(target).set(
        new Uint8Array(source, 0, Math.min(source.byteLength, length)),
      );
      return target;
    },
    configurable: true,
    writable: true,
  });
};

type AsyncIterableReadableStream<T> = ReadableStream<T> & AsyncIterable<T>;

const ensureReadableStreamAsyncIterator = () => {
  if (typeof ReadableStream === "undefined") return;
  const prototype = ReadableStream.prototype as ReadableStream<unknown> & {
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
  };
  if (typeof prototype[Symbol.asyncIterator] === "function") return;

  Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
    async *value(this: AsyncIterableReadableStream<unknown>) {
      const reader = this.getReader();
      try {
        while (true) {
          const result = await reader.read();
          if (result.done) return;
          yield result.value;
        }
      } finally {
        reader.releaseLock();
      }
    },
    configurable: true,
    writable: true,
  });
};

export const installPdfJsCompatibilityPolyfills = () => {
  ensurePromiseWithResolvers();
  ensureUrlParse();
  ensureUint8ArrayToHex();
  ensureGetOrInsertComputed();
  ensureMathSumPrecise();
  ensureArrayBufferTransferToFixedLength();
  ensureReadableStreamAsyncIterator();
};

const configurePdfWorker = () => {
  installPdfJsCompatibilityPolyfills();
  if (workerConfigured) return;
  if (pdfWorkerUrl) pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  workerConfigured = true;
};

type PdfDocumentLoadOptions = {
  signal?: AbortSignal;
  documentRevision?: string | null;
  deliveryUrl?: string | null;
  loadPolicy?: PdfLoadPolicy | null;
  mobileWebView?: boolean;
};

const SHA256_DOCUMENT_REVISION_PATTERN = /^sha256:[0-9a-f]{64}$/i;

const getVerifiedLoadPolicy = (options: PdfDocumentLoadOptions) => {
  const policy = options.loadPolicy;
  if (
    !options.documentRevision ||
    !SHA256_DOCUMENT_REVISION_PATTERN.test(options.documentRevision) ||
    !policy
  )
    return null;
  return normalizePdfLoadPolicy(policy, policy.page_count);
};

type DestroyablePdfDocument = {
  destroy?: () => void | Promise<void>;
};

export const destroyPdfDocument = async (
  documentProxy: DestroyablePdfDocument | null | undefined,
) => {
  await documentProxy?.destroy?.();
};

const createAbortError = () => {
  if (typeof DOMException !== "undefined") {
    return new DOMException("PDF document load was cancelled.", "AbortError");
  }
  const error = new Error("PDF document load was cancelled.");
  error.name = "AbortError";
  return error;
};

export const loadPdfDocument = async (
  sourceId: string,
  assetPath: string,
  options: PdfDocumentLoadOptions = {},
) => {
  // Capture before token lookup, imports, negotiation, or any other await. A to
  // B to A is a retired runtime even when the account/backend strings match.
  const runtimeCurrent = authService.captureRuntimeGuard();
  configurePdfWorker();
  const deliveryUrl =
    // The packaged WebView can connect only to the admitted API, not an edge
    // capability URL. Use the ordinary authorized HEAD/Range asset contract.
    !packaged && assetPath === "document"
      ? projectPdfDeliveryUrl(options.deliveryUrl, options.documentRevision)
      : undefined;
  const desktop =
    typeof window !== "undefined" &&
    window.noQuitLingoDesktop?.bindBackend &&
    getDesktopLocalAuthRuntime() === undefined;
  const url = deliveryUrl
    ? resolveBackendResourceUrl(deliveryUrl, { accessTokenFallback: "never" })
    : desktop || options.documentRevision
      ? buildContentAssetUrl(sourceId, assetPath, {
          documentRevision: options.documentRevision,
          ...(desktop && { accessTokenFallback: "never" }),
        })
      : buildContentAssetUrl(sourceId, assetPath);
  const nativeSession = getNativePdfSession();
  const assertNativeRequest = () => {
    if (
      options.signal?.aborted ||
      getNativePdfSession() !== nativeSession ||
      !isNativePdfSessionActive() ||
      nativeSession?.sourceId !== sourceId
    ) {
      throw createAbortError();
    }
  };
  const assertCurrent = () => {
    if (!runtimeCurrent() || options.signal?.aborted) throw createAbortError();
    if (nativeSession) assertNativeRequest();
  };
  let noQuitLingoFetch: typeof globalThis.fetch | undefined;
  if (!deliveryUrl && (nativeSession || desktop)) {
    assertCurrent();
    const expectedUrl = new URL(url, nativeSession?.baseUrl).href;
    noQuitLingoFetch = async (input, init) => {
      assertCurrent();
      if (String(input) !== expectedUrl) throw createAbortError();
      // The shared owner renews and retries this exact Range request once.
      // Stock PDF.js withCredentials:false still sends same-origin cookies.
      return authService.authFetch(expectedUrl, {
        ...init,
        credentials: "omit",
      });
    };
  }
  // Browser token lookup already yields. Native loads must also allow a
  // same-turn cleanup (notably StrictMode) before allocating a PDF.js worker.
  const token =
    nativeSession || desktop || deliveryUrl
      ? await Promise.resolve("")
      : await getAccessToken().catch(() => "");
  assertCurrent();
  if (packaged && !pdfWorkerUrl) {
    assertNativeRequest();
    const port = await window.noQuitLingoPdfWorker;
    if (!isNativePdfSessionActive()) port?.terminate();
    assertCurrent();
    if (!port) throw new Error("Packaged PDF worker unavailable");
    // This WebView owns one session. A document retry must not race PDF.js
    // destroying the previous document's worker or change global defaults.
    if (!sessionWorker) {
      sessionWorker = pdfjsLib.PDFWorker.create({ port });
      const unsubscribe = subscribeNativePdfSession(() => {
        if (isNativePdfSessionActive()) return;
        unsubscribe();
        sessionWorker?.destroy();
        sessionWorker = undefined;
        port.terminate();
      });
    }
  }
  let delivery: PdfDeliverySession | undefined;
  if (deliveryUrl) {
    const expectedUrl = new URL(url, nativeSession?.baseUrl).href;
    const scopedFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
      backend = false,
    ) => {
      assertCurrent();
      if (init?.signal?.aborted) throw createAbortError();
      const response = backend
        ? await authService.fetchBackend(String(input), init ?? {})
        : await globalThis.fetch(input, init);
      try {
        assertCurrent();
        if (init?.signal?.aborted) throw createAbortError();
        return response;
      } catch (error) {
        await response.body?.cancel().catch(() => undefined);
        throw error;
      }
    };
    delivery = new PdfDeliverySession({
      url: deliveryUrl,
      revision: options.documentRevision!,
      signal: options.signal,
      isCurrent: () => {
        try {
          assertCurrent();
          return true;
        } catch {
          return false;
        }
      },
      sessionRequest: (relative, init) => {
        assertCurrent();
        return authService.authFetch(
          resolveBackendResourceUrl(relative, { accessTokenFallback: "never" }),
          { ...init, credentials: "omit" },
          (input, options) => scopedFetch(input, options, true),
        );
      },
      edgeRequest: (edgeUrl, init) => scopedFetch(edgeUrl, init),
    });
    const owner = delivery;
    noQuitLingoFetch = (input, init) => {
      assertCurrent();
      if (String(input) !== expectedUrl)
        return Promise.reject(createAbortError());
      return owner.request(init);
    };
  }
  const httpHeaders = token ? { Authorization: `Bearer ${token}` } : {};
  const verifiedPolicy = getVerifiedLoadPolicy(options);
  const verifiedFlatPageTree =
    verifiedPolicy?.version === 1
      ? { pageCount: verifiedPolicy.page_count }
      : null;
  const verifiedPageTree =
    verifiedPolicy?.version === 2
      ? { pageCount: verifiedPolicy.page_count, root: verifiedPolicy.root }
      : null;
  let loadingTask: ReturnType<typeof pdfjsLib.getDocument>;
  try {
    loadingTask = pdfjsLib.getDocument({
      url,
      ...(sessionWorker ? { worker: sessionWorker } : {}),
      httpHeaders,
      ...(noQuitLingoFetch ? { noQuitLingoFetch } : {}),
      // Exact native assets support authenticated HEAD. Discover ranges without
      // starting a full-file body that can congest the first Range request even
      // after PDF.js cancels it. Small/unsupported responses retain GET fallback.
      ...(nativeSession &&
      options.documentRevision &&
      SHA256_DOCUMENT_REVISION_PATTERN.test(options.documentRevision)
        ? { noQuitLingoUseHeadProbe: true }
        : {}),
      disableStream: true,
      disableAutoFetch: true,
      ...(verifiedFlatPageTree
        ? { noQuitLingoVerifiedFlatPageTree: verifiedFlatPageTree }
        : {}),
      ...(verifiedPageTree
        ? { noQuitLingoVerifiedPageTree: verifiedPageTree }
        : {}),
      ...(options.mobileWebView && verifiedFlatPageTree
        ? { rangeChunkSize: PDFJS_MOBILE_VERIFIED_FLAT_RANGE_CHUNK_SIZE }
        : {}),
      wasmUrl: PDFJS_WASM_URL,
      ...(packaged
        ? {
            cMapUrl: `${PDFJS_ROOT}cmaps/`,
            standardFontDataUrl: `${PDFJS_ROOT}standard_fonts/`,
            iccUrl: `${PDFJS_ROOT}iccs/`,
            useWorkerFetch: true,
            useSystemFonts: false,
          }
        : {}),
      maxImageSize: PDFJS_MAX_IMAGE_PIXELS,
      canvasMaxAreaInBytes: PDFJS_CANVAS_MAX_AREA_BYTES,
    });
  } catch (error) {
    delivery?.dispose();
    throw error;
  }
  let unsubscribe = () => {};
  let taskDestroyed = false;
  const retireDelivery = () => {
    delivery?.dispose();
    unsubscribe();
    options.signal?.removeEventListener("abort", abortLoadingTask);
  };
  const abortLoadingTask = () => {
    retireDelivery();
    if (!taskDestroyed) {
      taskDestroyed = true;
      void Promise.resolve(loadingTask.destroy()).catch(() => undefined);
    }
  };
  options.signal?.addEventListener("abort", abortLoadingTask, { once: true });
  if (delivery) {
    const scopeChanged = () => {
      try {
        assertCurrent();
      } catch {
        abortLoadingTask();
      }
    };
    unsubscribe = nativeSession
      ? subscribeNativePdfSession(scopeChanged)
      : subscribeAuthSessionScope(scopeChanged);
  }

  try {
    const document = (await loadingTask.promise) as Awaited<
      typeof loadingTask.promise
    > &
      DestroyablePdfDocument;
    assertCurrent();
    if (delivery) {
      const destroy =
        document.destroy?.bind(document) ?? (() => loadingTask.destroy());
      document.destroy = () => {
        retireDelivery();
        return destroy();
      };
    }
    return document;
  } catch (error) {
    if (delivery) abortLoadingTask();
    else retireDelivery();
    throw delivery?.error ?? error;
  } finally {
    // Managed byte ownership outlives initial PDF.js load. Keep its retirement
    // fence until document destruction, not merely until the first page opens.
    if (!delivery)
      options.signal?.removeEventListener("abort", abortLoadingTask);
  }
};
