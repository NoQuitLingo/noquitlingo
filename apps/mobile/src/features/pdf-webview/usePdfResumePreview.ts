import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  createPdfResumePreview,
  type PdfReaderSession,
  type PdfResumePreview,
} from "@lumoralingo/shared/pdf-reader";
import type { createPdfReaderCacheHost } from "@lumoralingo/shared/client-cache";
import {
  getMobileClientCache,
  getMobilePageImageCache,
  subscribeMobileCacheStorage,
} from "../../lib/mobileClientCache";
import { mobilePageProgressStore } from "../../lib/mobilePageProgress";
import { createMobileImageResource } from "../../lib/mobileImageResource";
import { buildMobileContentAssetUrl } from "../visual-reading/comicAssetUrl";

type PreviewOwner = ReturnType<typeof createPdfResumePreview>;

/** Platform wiring only: shared logic owns cache eligibility and cancellation. */
export function usePdfResumePreview(options: {
  session: PdfReaderSession | null;
  isCurrent(): boolean;
  locale: string;
  hasPainted: boolean;
  cacheHost: RefObject<ReturnType<typeof createPdfReaderCacheHost> | null>;
  canAcquire?(): boolean;
}) {
  const { session, isCurrent, locale, cacheHost } = options;
  // A locale change must not resurrect a loading preview over an open reader.
  const [restoreLocale] = useState(locale);
  const ownerRef = useRef<PreviewOwner | null>(null);
  const canAcquireRef = useRef(options.canAcquire);
  canAcquireRef.current = options.canAcquire;
  const paintedRef = useRef(options.hasPainted);
  useLayoutEffect(() => {
    paintedRef.current = options.hasPainted;
  }, [options.hasPainted]);
  const [data, setData] = useState<PdfResumePreview | null>(null);
  useLayoutEffect(() => {
    setData(null);
    if (!session || !isCurrent()) return;
    const owner = createPdfResumePreview({
      session,
      isCurrent,
      canAcquire: () => canAcquireRef.current?.() ?? true,
      restoreManifest: () =>
        cacheHost.current?.restoreManifest(restoreLocale) ??
        Promise.resolve(null),
      progressStore: mobilePageProgressStore,
      images: getMobilePageImageCache(),
      resource: (page) =>
        createMobileImageResource(
          buildMobileContentAssetUrl(
            session.sourceId,
            `pages/${page.pageIndex}`,
            { documentRevision: page.revision },
          ),
          session.baseUrl,
          "pages",
        ),
    });
    ownerRef.current = owner;
    const unsubscribe = owner.subscribe(() => setData(owner.getSnapshot()));
    const relevant = (change: {
      scope: string | null;
      domains?: readonly string[];
    }) =>
      change.scope === session.scope &&
      (!change.domains || change.domains.includes("visual-content"));
    const cache = getMobileClientCache().subscribe((change) => {
      if (change.kind === "scope" || relevant(change)) owner.retire();
    });
    const storage = subscribeMobileCacheStorage((change) => {
      if (relevant(change)) owner.retire();
    });
    // Fast Refresh may replay setup without replacing the already-painted WebView.
    if (!paintedRef.current) void owner.start();
    return () => {
      unsubscribe();
      cache();
      storage();
      owner.dispose();
      if (ownerRef.current === owner) ownerRef.current = null;
    };
  }, [session, isCurrent, restoreLocale, cacheHost]);
  const actions = useMemo(
    () => ({
      ready(documentRevision: string | undefined, pageCount: number) {
        if (documentRevision)
          ownerRef.current?.setDocument({
            revision: documentRevision,
            pageCount,
          });
      },
      pageChanged(pageIndex: number) {
        ownerRef.current?.setPage(pageIndex);
      },
      rendered(documentRevision: string | undefined, pageIndex: number) {
        if (documentRevision)
          ownerRef.current?.rendered({ revision: documentRevision, pageIndex });
        else ownerRef.current?.retire(); // Older Web shell: no exact-byte proof for prefetch.
      },
      failed() {
        ownerRef.current?.failed();
      },
      retire() {
        ownerRef.current?.retire();
      },
    }),
    [],
  );
  return { data, actions };
}
