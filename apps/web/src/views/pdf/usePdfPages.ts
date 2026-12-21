import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getNativePdfSession } from "../../lib/nativePdfSession";
import type { PdfDocumentProxyLike } from "./PdfJsPage";

/** An online event may be the first evidence of recovery after a transport
 * failure. Do not rely on WebKit delivering the corresponding offline event. */
export function usePdfConnection(identity: string) {
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  const [generation, setGeneration] = useState(0);
  const reconnect = useRef<{ claimed: boolean } | null>(null);
  const retryDocument = useCallback(() => {
    reconnect.current = null;
    setOffline(false);
    setGeneration((value) => value + 1);
  }, []);
  const setOnline = useCallback((online: boolean) => {
    reconnect.current = online ? { claimed: false } : null;
    setOffline(!online);
    if (online) setGeneration((value) => value + 1);
  }, []);
  useEffect(() => {
    const disconnect = () => setOnline(false);
    const connect = () => setOnline(true);
    window.addEventListener("offline", disconnect);
    window.addEventListener("online", connect);
    return () => {
      reconnect.current = null;
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("online", connect);
    };
  }, [identity, setOnline]);

  // A network interface can return before the server. Claim the retry at
  // open, not failure: a later load must never inherit a successful reconnect.
  const takeReconnectRetry = useCallback(
    (signal: AbortSignal) => {
      const attempt = reconnect.current;
      if (!attempt || attempt.claimed) return;
      attempt.claimed = true;
      return (error: unknown) => {
        const failure = error as { name?: string; status?: number } | null;
        if (
          signal.aborted ||
          failure?.name === "AbortError" ||
          (failure?.status && failure.status < 500)
        )
          return;
        const timer = setTimeout(() => {
          if (reconnect.current === attempt) retryDocument();
        }, 2000);
        signal.addEventListener("abort", () => clearTimeout(timer), {
          once: true,
        });
      };
    },
    [retryDocument],
  );
  return { offline, generation, retryDocument, setOnline, takeReconnectRetry };
}

/** Don't wait for the PDF.js network deadline before trying retained pixels. */
export function usePdfSlowOpen(pending: boolean, identity: string) {
  const [slow, setSlow] = useState<string | null>(null);
  useEffect(() => {
    if (!pending) {
      setSlow(null);
      return;
    }
    const timer = setTimeout(() => setSlow(identity), 1500);
    return () => clearTimeout(timer);
  }, [identity, pending]);
  return pending && slow === identity;
}

/** Track mounted, successfully painted pages, including neighbors rendered
 * before they become visible. A placeholder or stale document is never a hit. */
export function usePdfPagePaint(
  identity: string,
  pdfDocument: PdfDocumentProxyLike | null,
  pageIndex: number,
  pageCount: number,
) {
  const owner = useMemo(
    () => ({ identity, pdfDocument }),
    [identity, pdfDocument],
  );
  const [painted, setPainted] = useState(
    () => new Map<number, { owner: typeof owner }>(),
  );
  const markPainted = useCallback(
    (index: number) => {
      const paint = { owner };
      setPainted((pages) => new Map(pages).set(index, paint));
      return () =>
        setPainted((pages) => {
          if (pages.get(index) !== paint) return pages;
          const next = new Map(pages);
          next.delete(index);
          return next;
        });
    },
    [owner],
  );
  const readable = painted.get(pageIndex)?.owner === owner;
  // One retry reopens the document. Prefer the current miss, then the next.
  // A previous gap can be the only one in view when both pages fit on screen.
  const nextMissing =
    pageIndex + 1 < pageCount && painted.get(pageIndex + 1)?.owner !== owner;
  const recoveryIndex = readable
    ? pageIndex + (nextMissing ? 1 : -1)
    : pageIndex;
  return { markPainted, readable, recoveryIndex };
}

export function useWebPdfPageCache(
  scope: string | null | undefined,
  sourceId: string | null,
  revision: string | null,
  pageIndex: number,
  pageCount: number,
  enabled: boolean,
) {
  useEffect(() => {
    if (getNativePdfSession() || !enabled || !scope || !sourceId || !revision)
      return;
    let retired = false;
    let cancel: (() => void) | undefined;
    if (import.meta.env.MODE !== "native-pdf")
      void import("./webPdfPages")
        .then(({ prepareWebPdfPages }) => {
          if (!retired)
            cancel = prepareWebPdfPages(scope, sourceId, {
              revision,
              pageIndex,
              pageCount,
            });
        })
        .catch(() => undefined);
    return () => {
      retired = true;
      cancel?.();
    };
  }, [enabled, pageCount, pageIndex, revision, scope, sourceId]);
}
