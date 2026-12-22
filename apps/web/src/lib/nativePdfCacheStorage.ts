import {
  isPdfReaderSessionAdmitted,
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared/pdf-reader";
import {
  PDF_CACHE_BRIDGE_DEADLINE_MS,
  PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS,
  PDF_CACHE_BRIDGE_MAX_PENDING,
  PDF_PAGE_PART_BYTES,
  PAGE_IMAGE_CACHE_LIMITS,
  sniffCachedImage,
  type PdfPagePart,
  type CacheInvalidation,
  type CacheStorageSnapshot,
  type ClientCacheStorage,
  type PdfCacheHostMessage,
} from "@noquitlingo/shared/client-cache";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
  subscribeNativePdfSession,
} from "./nativePdfSession";

/** Transport only. Native owns storage, quotas and validation. A missing bridge
 * fails closed to online reads, never to WebView IndexedDB or cookie auth. */
export function createNativePdfCacheStorage(
  session: PdfReaderSession,
): ClientCacheStorage & {
  prime(key: string): void;
  dispose(): void;
  readPage(
    revision: string,
    pageIndex: number,
    signal: AbortSignal,
  ): Promise<Blob | null>;
} {
  let initial: {
    key: string;
    expiresAt: number;
    result: Promise<CacheStorageSnapshot>;
  } | null = null;
  let serial = 0;
  let retired = false;
  let pageEpoch = 0;
  const listeners = new Set<(change: CacheInvalidation) => void>();
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: () => void; timer: number }
  >();
  const unavailable = () => new Error("Native PDF cache unavailable");
  const current = () => {
    const active = getNativePdfSession();
    return (
      !retired &&
      isNativePdfSessionActive() &&
      isPdfReaderSessionAdmitted(session) &&
      active?.id === session.id &&
      active.scope === session.scope &&
      active.sourceId === session.sourceId &&
      active.baseUrl === session.baseUrl &&
      active.version === session.version &&
      active.displayUntil === session.displayUntil
    );
  };
  const handleMessage = (event: MessageEvent) => {
    if (
      !current() ||
      (typeof event.data === "string" &&
        event.data.length > PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS)
    )
      return;
    const message = unwrapPdfReaderMessage(
      event.data,
      session,
    ) as PdfCacheHostMessage | null;
    if (message?.type === "PDF_CACHE_INVALIDATED") {
      const change = message.change;
      if (
        change?.scope !== session.scope ||
        (change.mode !== undefined &&
          change.mode !== "refresh" &&
          change.mode !== "repair") ||
        (change.reason !== undefined &&
          ![
            "unauthorized",
            "forbidden",
            "not-found",
            "revision-changed",
          ].includes(change.reason))
      )
        return;
      initial = null;
      pageEpoch++;
      // The bridge never represents other domains, even for an account-wide clear.
      listeners.forEach((listener) =>
        listener({
          scope: session.scope,
          domains: ["visual-content"],
          reason: change.reason,
          ...(!change.reason && change.mode ? { mode: change.mode } : {}),
        }),
      );
    } else if (message?.type === "PDF_CACHE_RESULT") {
      const operation = pending.get(message.requestId);
      if (!operation) return;
      pending.delete(message.requestId);
      window.clearTimeout(operation.timer);
      if (message.ok) operation.resolve(message.result);
      else operation.reject();
    }
  };
  const dispose = () => {
    if (retired) return;
    retired = true;
    initial = null;
    for (const operation of pending.values()) {
      window.clearTimeout(operation.timer);
      operation.reject();
    }
    pending.clear();
    listeners.clear();
    window.removeEventListener("message", handleMessage);
    window.removeEventListener("pagehide", dispose);
    unsubscribeSession();
  };
  const unsubscribeSession = subscribeNativePdfSession(() => {
    if (!isNativePdfSessionActive()) dispose();
  });
  window.addEventListener("message", handleMessage);
  window.addEventListener("pagehide", dispose);
  const request = <T>(
    scope: string,
    fields: Record<string, unknown>,
  ): Promise<T> => {
    if (
      !current() ||
      scope !== session.scope ||
      pending.size >= PDF_CACHE_BRIDGE_MAX_PENDING
    )
      return Promise.reject(unavailable());
    return new Promise<T>((resolve, reject) => {
      const requestId = ++serial;
      const packet = wrapPdfReaderMessage(session, {
        ...fields,
        type: "PDF_CACHE_REQUEST",
        requestId,
        expiresAt: Date.now() + PDF_CACHE_BRIDGE_DEADLINE_MS,
      });
      if (
        packet.length > PDF_CACHE_BRIDGE_MAX_MESSAGE_CHARS ||
        !window.ReactNativeWebView
      ) {
        reject(unavailable());
        return;
      }
      const timer = window.setTimeout(() => {
        pending.delete(requestId);
        reject(unavailable());
      }, PDF_CACHE_BRIDGE_DEADLINE_MS);
      pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject: () => reject(unavailable()),
        timer,
      });
      try {
        window.ReactNativeWebView.postMessage(packet);
      } catch {
        pending.delete(requestId);
        window.clearTimeout(timer);
        reject(unavailable());
      }
    });
  };
  const read = (scope: string, key: string) =>
    request<CacheStorageSnapshot>(scope, { operation: "read", key });
  return {
    dispose,
    async readPage(revision, pageIndex, signal) {
      const epoch = pageEpoch;
      let bytes: Uint8Array<ArrayBuffer> | undefined;
      let offset = 0;
      do {
        if (signal.aborted || !current() || epoch !== pageEpoch) return null;
        const result = await request<PdfPagePart | null>(session.scope, {
          operation: "page",
          revision,
          pageIndex,
          part: offset / PDF_PAGE_PART_BYTES,
        });
        if (!result || signal.aborted || !current() || epoch !== pageEpoch)
          return null;
        const { size, data } = result;
        if (
          !Number.isSafeInteger(size) ||
          size <= offset ||
          size > PAGE_IMAGE_CACHE_LIMITS.maxEntryBytes ||
          (bytes && size !== bytes.length) ||
          typeof data !== "string" ||
          data.length > 4 * Math.ceil(PDF_PAGE_PART_BYTES / 3)
        )
          throw unavailable();
        const decoded = atob(data);
        if (decoded.length !== Math.min(PDF_PAGE_PART_BYTES, size - offset))
          throw unavailable();
        bytes ??= new Uint8Array(size);
        for (let i = 0; i < decoded.length; i++)
          bytes[offset++] = decoded.charCodeAt(i);
      } while (offset < bytes.length);
      const type = sniffCachedImage(bytes, PAGE_IMAGE_CACHE_LIMITS);
      return type ? new Blob([bytes], { type }) : null;
    },
    // Overlap a single native read with the initial React mount. This is not
    // a second cache: the ordinary reader still validates age and admission.
    prime(key) {
      if (!current() || initial) return;
      const expiresAt = Date.now() + PDF_CACHE_BRIDGE_DEADLINE_MS;
      const result = read(session.scope, key);
      initial = { key, expiresAt, result };
      // Retirement or a failed mount can leave this read without a consumer.
      void result.catch(() => undefined);
    },
    read(scope, key) {
      const first = initial;
      initial = null;
      if (
        first?.key === key &&
        scope === session.scope &&
        current() &&
        Date.now() < first.expiresAt
      )
        return first.result;
      return read(scope, key);
    },
    commit(entry, generation) {
      initial = null;
      return request(entry.scope, { operation: "commit", entry, generation });
    },
    async invalidate(scope, domains, reason, mode) {
      if (domains && !domains.includes("visual-content")) return;
      initial = null;
      await request(scope, {
        operation: "invalidate",
        reason,
        ...(mode ? { mode } : {}),
      });
    },
    usage: async () => {
      throw unavailable();
    }, // Native Settings owns global diagnostics.
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
