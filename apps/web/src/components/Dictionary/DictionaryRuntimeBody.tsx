import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { useDeviceDictionaryEntries } from "@noquitlingo/shared/local-dictionaries/entries-view-model";
import { dictionaryRequestId } from "@noquitlingo/shared/local-dictionaries/reader";
import type {
  DictionaryHtmlBody,
  DictionaryRuntimePort,
  LocalDictionaryErrorCode,
  LocalDictionaryPort,
} from "@noquitlingo/shared/local-dictionaries";
import type { ResolvedDictionaryTheme } from "@noquitlingo/shared/local-dictionaries/presentation";
import { useHelpDisclosure, type LookupOrigin } from "@noquitlingo/shared";

/** Trusted controls stay outside the native content rectangle. The publisher
 * WebContents has no access to this renderer or its preload. */
export function DictionaryRuntimeBody({
  port,
  runtime,
  installationId,
  revision,
  body,
  query,
  theme,
  onLookupTerm,
  onBeforeExpose,
  disclosureIdentity,
  hidden = false,
}: {
  port: LocalDictionaryPort;
  runtime: DictionaryRuntimePort;
  installationId: string;
  revision: string;
  body: DictionaryHtmlBody;
  query: string;
  theme: ResolvedDictionaryTheme;
  onLookupTerm?: (term: string, origin?: LookupOrigin) => void;
  onBeforeExpose?: (eventId: string) => Promise<boolean>;
  disclosureIdentity?: string;
  hidden?: boolean;
}) {
  const { t, formatter } = useI18n();
  const entries = useDeviceDictionaryEntries({
    port,
    installationId,
    revision,
    body,
    query,
  });
  const [suggestion, setSuggestion] = useState<string>();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-device-dictionary-body>
      {entries.data.body.total > 1 && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-default p-2"
          aria-label={t("dictionary:linked.entries")}
        >
          {entries.data.offset > 0 && (
            <button
              type="button"
              disabled={entries.data.pending}
              onClick={entries.actions.previous}
            >
              {t("dictionary:linked.previous")}
            </button>
          )}
          {entries.data.body.documents.map((doc, index) => (
            <button
              type="button"
              key={doc.documentId}
              disabled={entries.data.pending}
              aria-pressed={index === entries.data.selected}
              onClick={() => entries.actions.select(index)}
              className="rounded border border-border-default px-3 py-2 text-sm text-text-primary"
            >
              {formatter.formatNumber(entries.data.offset + index + 1)}
            </button>
          ))}
          {entries.data.body.nextOffset !== undefined && (
            <button
              type="button"
              disabled={entries.data.pending}
              onClick={entries.actions.next}
            >
              {t("dictionary:linked.next")}
            </button>
          )}
        </div>
      )}
      {suggestion && (
        <div className="flex shrink-0 flex-wrap gap-2 border-b border-border-default p-2">
          <button
            type="button"
            onClick={() => {
              const word = suggestion;
              setSuggestion(undefined);
              onLookupTerm?.(word, {
                sourceTerm: query,
                relation: "dictionary-entry",
                dictionarySourceId: `device:${installationId}`,
              });
            }}
          >
            {t("dictionary:actions.lookUp", { term: suggestion })}
          </button>
          <button type="button" onClick={() => setSuggestion(undefined)}>
            {t("common:actions.cancel")}
          </button>
        </div>
      )}
      {entries.data.code && (
        <div role="status" className="p-3">
          <p>{t("dictionary:cache.readFailed")}</p>
          <button type="button" onClick={entries.actions.retry}>
            {t("common:actions.retry")}
          </button>
        </div>
      )}
      {!entries.data.document && !entries.data.code && (
        <p role="status" className="p-4 text-text-muted">
          {t("dictionary:status.preparing")}
        </p>
      )}
      {entries.data.document && (
        <RuntimeViewport
          key={`${installationId}:${revision}:${entries.data.document.documentId}`}
          runtime={runtime}
          installationId={installationId}
          revision={revision}
          documentId={entries.data.document.documentId}
          theme={theme}
          onEntry={setSuggestion}
          onBeforeExpose={onBeforeExpose}
          disclosureIdentity={disclosureIdentity}
          hidden={hidden}
        />
      )}
    </div>
  );
}
function RuntimeViewport({
  runtime,
  installationId,
  revision,
  documentId,
  theme,
  onEntry,
  onBeforeExpose,
  disclosureIdentity,
  hidden,
}: {
  runtime: DictionaryRuntimePort;
  installationId: string;
  revision: string;
  documentId: string;
  theme: ResolvedDictionaryTheme;
  onEntry: (term: string | undefined) => void;
  onBeforeExpose?: (eventId: string) => Promise<boolean>;
  disclosureIdentity?: string;
  hidden: boolean;
}) {
  const { t } = useI18n();
  const gated = Boolean(onBeforeExpose);
  const { admit, isCurrent } = useHelpDisclosure({
    identity: JSON.stringify([
      disclosureIdentity,
      "dictionary",
      installationId,
      revision,
      documentId,
    ]),
    onExpose: onBeforeExpose,
  });
  const element = useRef<HTMLDivElement>(null);
  const hiddenRef = useRef(hidden);
  const syncLayout = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    hiddenRef.current = hidden;
    syncLayout.current?.();
  }, [hidden]);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<
    "loading" | "ready" | LocalDictionaryErrorCode
  >("loading");
  useEffect(() => {
    onEntry(undefined);
  }, [onEntry]);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const viewId = dictionaryRequestId();
    let live = true,
      retired = false,
      disclosed = !gated;
    setState("loading");
    const bounds = () => {
      const rect = node.getBoundingClientRect();
      // CSS in this renderer cannot hide a separate native content view.
      const visible =
        !hiddenRef.current && disclosed && (!gated || isCurrent());
      return {
        x: Math.max(0, rect.x),
        y: Math.max(0, rect.y),
        width: visible ? Math.max(0, rect.width) : 0,
        height: visible ? Math.max(0, rect.height) : 0,
      };
    };
    const dispose = runtime.subscribe((event) => {
      if (!live || event.viewId !== viewId) return;
      if (event.type === "entry") onEntry(event.term);
      else {
        retired = true;
        setState(event.type === "failed" ? event.code : "cancelled");
      }
    });
    void runtime
      .request({
        operation: "open",
        viewId,
        installationId,
        revision,
        documentId,
        theme,
        bounds: bounds(),
      })
      .then(
        async (result) => {
          if (!live || retired) return;
          if (result.status !== "ok") {
            setState(result.code);
            return;
          }
          try {
            if (!(await admit())) {
              if (live && !retired) setState("read-failed");
              return;
            }
            if (!live || retired || (gated && !isCurrent())) return;
            disclosed = true;
            if (gated) {
              const laidOut = await runtime.request({
                operation: "layout",
                viewId,
                bounds: bounds(),
              });
              if (live && !retired)
                setState(laidOut.status === "ok" ? "ready" : laidOut.code);
            } else {
              setState("ready");
            }
          } catch {
            if (live && !retired) setState("read-failed");
          }
        },
        () => {
          if (live) setState("read-failed");
        },
      );
    const resize = () => {
      void runtime
        .request({ operation: "layout", viewId, bounds: bounds() })
        .catch(() => {
          if (live) setState("read-failed");
        });
    };
    syncLayout.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", resize, true);
    return () => {
      live = false;
      syncLayout.current = null;
      dispose();
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", resize, true);
      void runtime.request({ operation: "close", viewId }).catch(() => {});
    };
  }, [
    runtime,
    installationId,
    revision,
    documentId,
    theme,
    retry,
    onEntry,
    gated,
    admit,
    isCurrent,
  ]);
  return (
    <div
      ref={element}
      className="relative min-h-0 flex-1 bg-surface-canvas"
      aria-busy={state === "loading"}
      data-dictionary-runtime
    >
      {state !== "ready" && (
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-surface-canvas p-4 text-sm text-text-muted"
        >
          <p>
            {t(
              state === "loading"
                ? "dictionary:status.preparing"
                : state === "source-changed"
                  ? "dictionary:linked.changed"
                  : "dictionary:cache.readFailed",
            )}
          </p>
          {state !== "loading" && (
            <button
              type="button"
              onClick={() => setRetry((value) => value + 1)}
            >
              {t("common:actions.retry")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
