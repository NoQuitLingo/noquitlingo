import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPdfTextWindows } from "@lumoralingo/shared/pdf-reader";
import type { PdfManifestTextLayer } from "@lumoralingo/shared/client-cache";
import { getPdfBundle } from "../../api/pdf";
import { getWebClientCache } from "../../lib/webClientCache";

type TextPage = PdfManifestTextLayer["pages"][number];
export function usePdfTextWindows(options: {
  sourceId: string | null;
  revision: string | null;
  pageCount: number;
  pageIndex: number;
  retryEpoch: number;
  initialPages: TextPage[];
  enabled?: boolean;
  onFailure: (error: unknown, currentWindow: boolean) => void;
}) {
  const {
    sourceId,
    revision,
    pageCount,
    pageIndex,
    retryEpoch,
    initialPages,
    enabled = true,
    onFailure,
  } = options;
  const identity = JSON.stringify([sourceId, revision, pageCount, retryEpoch]);
  const [snapshot, setSnapshot] = useState<{
    identity: string;
    pages: TextPage[];
    error: unknown | null;
  }>({ identity: "", pages: [], error: null });
  const owner = useRef<ReturnType<typeof createPdfTextWindows> | null>(null);
  useLayoutEffect(() => {
    if (!sourceId || !revision || !pageCount) return;
    // Each effect setup gets its own owner, including StrictMode's probe setup.
    const next = createPdfTextWindows({
      sourceId,
      revision,
      pageCount,
      initialPages,
      onFailure,
      request: ({ minPage, maxPage, signal }) =>
        getPdfBundle(sourceId, {
          includeTextLayer: true,
          textLayerMinPage: minPage,
          textLayerMaxPage: maxPage,
          documentRevision: revision,
          signal,
        }),
    });
    owner.current = next;
    const publish = () => setSnapshot({ identity, ...next.getSnapshot() });
    const unsubscribe = next.subscribe(publish);
    publish();
    const unsubscribeScope = getWebClientCache().subscribe((change) => {
      if (change.kind !== "scope") return;
      next.dispose();
      if (owner.current === next) owner.current = null;
      setSnapshot({ identity, pages: [], error: null });
    });
    return () => {
      next.dispose();
      unsubscribe();
      unsubscribeScope();
      if (owner.current === next) owner.current = null;
    };
  }, [identity, sourceId, revision, pageCount, initialPages, onFailure]);
  useEffect(() => {
    if (enabled) owner.current?.select(pageIndex);
  }, [enabled, identity, pageIndex]);
  const retry = useCallback(() => owner.current?.retry(), []);
  return {
    pages: snapshot.identity === identity ? snapshot.pages : [],
    error: snapshot.identity === identity ? snapshot.error : null,
    retry,
  };
}
