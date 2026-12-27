import { runWithRequestDeadline } from "@noquitlingo/api";
import type {
  MediaReadCache,
  MediaResource,
} from "../clientCache/media/mediaReadCache";
import type { MediaFile } from "../clientCache/media/types";
import {
  isExactDocumentRevision,
  type PdfManifest,
} from "../clientCache/resources/pdfManifest";
import {
  pageProgressKey,
  parsePageBookmark,
  type PageProgressStore,
} from "./pageProgress";
import {
  isPdfReaderSessionAdmitted,
  pdfReaderSessionDeadline,
  type PdfReaderSession,
} from "./pdfReaderSession";

export interface PdfPreviewDocument {
  revision: string;
  pageCount: number;
}
export interface PdfPreviewPage extends PdfPreviewDocument {
  pageIndex: number;
}
export interface PdfResumePreview extends PdfPreviewPage {
  file: MediaFile;
  resourceKey: string;
  width: number;
  height: number;
}

/** The only automatic network work for a settled PDF location. A Wi-Fi
 * association supplies a revocable signal, not an estimate of link speed. */
export function schedulePdfPageCache(
  page: PdfPreviewPage,
  options: {
    images: MediaReadCache;
    resource(page: PdfPreviewPage): Promise<MediaResource | null>;
    canAcquire(): boolean;
    /** The visual fallback already acquired the current image to display it. */
    displayedAsImage?: boolean;
    wifiSignal?(): AbortSignal | undefined;
  },
) {
  const controller = new AbortController();
  const { signal } = controller;
  const current = () => !signal.aborted && options.canAcquire();
  const cancel = () => controller.abort();
  const prepare = async () => {
    let wifi: AbortSignal | undefined;
    try {
      const end = Math.min(page.pageCount, page.pageIndex + 3);
      for (let index = page.pageIndex; index < end; index++) {
        if (!current()) return;
        if (index === page.pageIndex + 1) {
          wifi = options.wifiSignal?.();
          if (!wifi || wifi.aborted) return;
          wifi.addEventListener("abort", cancel, { once: true });
        }
        const resource = await options.resource({ ...page, pageIndex: index });
        if (!resource || !current()) return;
        const result = await options.images.read(
          resource,
          options.displayedAsImage && index === page.pageIndex
            ? { signal, cacheOnly: true }
            : { signal },
        );
        result.file?.release();
        if (!result.file || result.refreshFailed || result.transient) return;
      }
    } finally {
      wifi?.removeEventListener("abort", cancel);
    }
  };
  const timer = setTimeout(() => {
    void prepare().catch(() => {
      // A failed optional read never blocks the reader or starts a retry loop.
    });
  }, 500);
  return () => {
    clearTimeout(timer);
    cancel();
  };
}

/** A loading-only projection of existing raster bytes. No bookmark writes,
 * learning events, document downloads or independent persistence owner. */
export function createPdfResumePreview(options: {
  session: PdfReaderSession;
  isCurrent(): boolean;
  /** Authenticated reachability for speculative reads, not local admission. */
  canAcquire?(): boolean;
  wifiSignal?(): AbortSignal | undefined;
  restoreManifest(): Promise<PdfManifest | null>;
  progressStore: PageProgressStore;
  images: MediaReadCache;
  resource(page: PdfPreviewPage): Promise<MediaResource | null>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const { session, images } = options;
  const admission = images.getAdmission();
  const restore = new AbortController();
  let alive = true;
  let started = false;
  let restoreAllowed = true;
  let snapshot: PdfResumePreview | null = null;
  let document: PdfPreviewDocument | null = null;
  let selectedPage = 0;
  let selectionObserved = false;
  let prefetch: (() => void) | null = null;
  let scheduledKey: string | null = null;
  const listeners = new Set<() => void>();
  const current = () =>
    alive &&
    options.isCurrent() &&
    isPdfReaderSessionAdmitted(session, now()) &&
    images.getAdmission() === admission &&
    admission.scope === session.scope;
  const validDocument = (value: PdfPreviewDocument) =>
    isExactDocumentRevision(value.revision) &&
    Number.isSafeInteger(value.pageCount) &&
    value.pageCount > 0;
  const matchesDocument = (
    value: PdfPreviewDocument,
    other: PdfPreviewDocument,
  ) => value.revision === other.revision && value.pageCount === other.pageCount;
  const publish = (value: PdfResumePreview | null) => {
    const previous = snapshot;
    snapshot = value;
    listeners.forEach((listener) => listener());
    previous?.file.release();
  };
  const hide = () => {
    restoreAllowed = false;
    restore.abort();
    if (snapshot) publish(null);
  };
  const cancelPrefetch = () => {
    prefetch?.();
    prefetch = null;
    scheduledKey = null;
  };
  const retire = () => {
    if (!alive) return;
    alive = false;
    hide();
    cancelPrefetch();
  };
  const unsubscribe = images.subscribe((change) => {
    if (change.kind === "scope" || change.scope === session.scope) retire();
  });
  const canAcquire = () => options.canAcquire?.() ?? session.version === 1;
  const deadline = pdfReaderSessionDeadline(session);
  const expiry =
    deadline === null
      ? undefined
      : setTimeout(retire, Math.max(0, deadline - now()));

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async start() {
      if (started || !current()) return;
      started = true;
      try {
        const manifest = await runWithRequestDeadline(
          () => options.restoreManifest(),
          1_500,
          restore.signal,
        );
        if (
          !manifest ||
          !current() ||
          !restoreAllowed ||
          manifest.id !== session.sourceId
        )
          return;
        const identity = {
          scope: session.scope,
          sourceType: "pdf" as const,
          sourceId: session.sourceId,
          revision: manifest.metadata.document_revision,
          pageCount: manifest.metadata.page_count,
        };
        const key = pageProgressKey(identity);
        const raw = await runWithRequestDeadline(
          () => options.progressStore.read(key),
          1_500,
          restore.signal,
        );
        const bookmark = parsePageBookmark(key, raw);
        if (
          !bookmark ||
          bookmark.pageCount !== identity.pageCount ||
          !current() ||
          !restoreAllowed
        )
          return;
        const page = {
          revision: identity.revision,
          pageCount: identity.pageCount,
          pageIndex: bookmark.pageIndex,
        };
        const eligible = () =>
          current() &&
          restoreAllowed &&
          (!document || matchesDocument(page, document)) &&
          (!selectionObserved || selectedPage === page.pageIndex);
        if (!eligible()) return;
        const resource = await options.resource(page);
        if (!resource || !eligible()) return;
        const result = await images.read(resource, {
          cacheOnly: true,
          signal: restore.signal,
        });
        if (!result.file) return;
        if (!eligible()) {
          result.file.release();
          return;
        }
        const geometry = manifest.metadata.page_refs[page.pageIndex];
        if (!geometry?.width || !geometry.height) {
          result.file.release();
          return;
        }
        publish({
          ...page,
          resourceKey: resource.key,
          file: result.file,
          width: geometry.width,
          height: geometry.height,
        });
      } catch {
        // Optional preview failure never replaces or retries the ordinary reader.
      }
    },
    setDocument(value: PdfPreviewDocument) {
      if (!current() || !validDocument(value)) return;
      if (document && !matchesDocument(document, value)) {
        hide();
        cancelPrefetch();
      }
      document = value;
      if (snapshot && !matchesDocument(snapshot, value)) hide();
    },
    setPage(pageIndex: number) {
      if (!current() || !Number.isSafeInteger(pageIndex) || pageIndex < 0)
        return;
      if (selectedPage !== pageIndex) {
        cancelPrefetch();
        if (selectionObserved) hide();
      }
      selectedPage = pageIndex;
      selectionObserved = true;
      if (snapshot && snapshot.pageIndex !== pageIndex) hide();
    },
    rendered(page: { revision: string; pageIndex: number }) {
      if (
        !current() ||
        !document ||
        document.revision !== page.revision ||
        page.pageIndex !== selectedPage ||
        !Number.isSafeInteger(page.pageIndex) ||
        page.pageIndex < 0 ||
        page.pageIndex >= document.pageCount
      )
        return;
      hide();
      const identity = { ...document, pageIndex: page.pageIndex };
      const key = JSON.stringify(identity);
      if (scheduledKey === key) return;
      cancelPrefetch();
      scheduledKey = key;
      prefetch = schedulePdfPageCache(identity, {
        images,
        resource: options.resource,
        canAcquire: () => current() && canAcquire(),
        wifiSignal: options.wifiSignal,
      });
    },
    showOfflinePage() {
      hide();
      cancelPrefetch();
    },
    failed() {
      const resourceKey = snapshot?.resourceKey;
      retire();
      if (resourceKey)
        void images.invalidateScope(session.scope, undefined, resourceKey);
    },
    retire,
    dispose() {
      retire();
      clearTimeout(expiry);
      unsubscribe();
      listeners.clear();
    },
  };
}
