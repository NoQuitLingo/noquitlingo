import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import { CloudOff } from "lucide-react";
import { RetryIconButton } from "../../components/ui/RetryIconButton";
import {
  getNativePdfSession,
  isNativePdfSessionActive,
} from "../../lib/nativePdfSession";
import { readNativePdfPage } from "../../lib/nativePdfClientCache";
import { getWebClientCache } from "../../lib/webClientCache";

interface Props {
  sourceId: string;
  scope: string;
  revision: string;
  index: number;
  style?: CSSProperties;
  onPaint: (index: number) => () => void;
  onRetry: () => void;
  recoveryIndex: number;
  offline: boolean;
  pending: boolean;
}

async function readPage(
  {
    sourceId,
    scope,
    revision,
    index,
  }: Pick<Props, "sourceId" | "scope" | "revision" | "index">,
  signal: AbortSignal,
  withdraw: () => void,
) {
  const session = getNativePdfSession();
  if (session && isNativePdfSessionActive()) {
    if (session.scope !== scope || session.sourceId !== sourceId) return null;
    const blob = await readNativePdfPage(revision, index, signal);
    if (
      !blob ||
      signal.aborted ||
      !isNativePdfSessionActive() ||
      getNativePdfSession() !== session
    )
      return null;
    const uri = URL.createObjectURL(blob);
    return { uri, release: () => URL.revokeObjectURL(uri) };
  }
  if (session) return null;
  const browser =
    import.meta.env.MODE === "native-pdf"
      ? null
      : await import("./webPdfPages");
  if (!browser) return null;
  if (signal.aborted) return null;
  return browser.readWebPdfPage(
    scope,
    sourceId,
    revision,
    index,
    signal,
    withdraw,
  );
}

export function PdfPageRetry({
  index,
  offline = false,
  onRetry,
}: Pick<Props, "index" | "onRetry"> & { offline?: boolean }) {
  const { t, formatter } = useI18n();
  const page = formatter.formatNumber(index + 1);
  return (
    <div className="flex max-w-full items-center gap-2 px-6 text-sm text-text-secondary">
      <span>
        {t(
          offline ? "content:pdf.pageOffline" : "content:pdf.pageDisplayFailed",
          { page },
        )}
      </span>
      <RetryIconButton
        label={t("content:pdf.retryPage", { page })}
        onClick={onRetry}
      />
    </div>
  );
}

/** A cache miss occupies the page slot, not the reader shell: scrolling back
 * and reconnecting must remain possible even if the first restore missed. */
export function PdfOfflinePage(props: Props) {
  const { sourceId, scope, revision, index, style, onPaint, onRetry } = props;
  const { t, formatter } = useI18n();
  const page = formatter.formatNumber(index + 1);
  const [uri, setUri] = useState<string | null>();
  const [decoded, setDecoded] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let held: { release(): void } | null = null;
    const withdraw = () => {
      controller.abort();
      held?.release();
      held = null;
      setUri(null);
    };
    const cache = getWebClientCache();
    if (cache.getScope() !== scope || !cache.canRestoreScope(scope)) {
      setUri(null);
      return;
    }
    const unsubscribe = cache.subscribe((event) => {
      if (
        event.kind === "scope" ||
        (event.scope === scope &&
          event.mode !== "refresh" &&
          (!event.domains || event.domains.includes("visual-content")))
      )
        withdraw();
    });
    setUri(undefined);
    void readPage({ sourceId, scope, revision, index }, signal, withdraw).then(
      (file) => {
        if (signal.aborted) {
          file?.release();
          return;
        }
        held = file;
        setUri(file?.uri ?? null);
      },
      () => {
        if (!signal.aborted) setUri(null);
      },
    );
    return () => {
      unsubscribe();
      controller.abort();
      held?.release();
    };
  }, [scope, sourceId, revision, index]);
  useEffect(() => {
    if (uri && decoded === uri) return onPaint(index);
  }, [decoded, index, onPaint, uri]);

  return (
    <div
      style={style}
      className="flex h-full w-full items-center justify-center"
    >
      {uri ? (
        <img
          src={uri}
          data-pdf-cached-page={index}
          alt={t("content:pdf.pageAlt", { page })}
          className="h-full w-full object-contain"
          draggable={false}
          onLoad={(event) => {
            if (event.currentTarget.naturalWidth > 0) setDecoded(uri);
            else setUri(null);
          }}
          onError={() => setUri(null)}
        />
      ) : uri === null && index !== props.recoveryIndex ? (
        <div className="flex items-center gap-2 text-sm text-text-muted">
          {props.offline ? (
            <CloudOff className="size-4 shrink-0" aria-hidden="true" />
          ) : null}
          <span>{t("content:pdf.pageNumber", { page })}</span>
        </div>
      ) : uri === null && !props.pending ? (
        <PdfPageRetry index={index} offline={props.offline} onRetry={onRetry} />
      ) : (
        <span role="status" className="text-sm text-text-muted">
          {t("content:pdf.loading")}
        </span>
      )}
    </div>
  );
}
