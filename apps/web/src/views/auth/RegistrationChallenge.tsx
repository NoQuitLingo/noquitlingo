import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useI18n } from "@noquitlingo/i18n/react";
import { useSecurityRetry } from "@noquitlingo/shared";
import {
  registrationChallengeUrl,
  parseRegistrationChallengeMessage,
  TURNSTILE_HEIGHT,
  TURNSTILE_NORMAL_WIDTH,
  type RegistrationStatus,
  type TurnstileSize,
} from "@noquitlingo/api";
import { Button } from "../../components/ui";

function sizeForWidth(width: number): TurnstileSize {
  return width >= TURNSTILE_NORMAL_WIDTH ? "normal" : "compact";
}

export function RegistrationChallenge({
  settings,
  attempt,
  onToken,
  origin,
  pauseSeconds = 0,
}: {
  settings: RegistrationStatus;
  attempt: number;
  onToken: (token: string | null) => void;
  origin?: string;
  pauseSeconds?: number;
}) {
  const { t, formatter } = useI18n();
  const id = useId();
  const security = useSecurityRetry(id, attempt, origin);
  const { failure: markFailed, ready: securityReady } = security;
  const ready = securityReady && pauseSeconds === 0;
  const [retry, setRetry] = useState(0);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  useEffect(() => {
    if (!url && securityReady) markFailed();
  }, [url, securityReady, markFailed]);
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [measuredSize, setMeasuredSize] = useState<TurnstileSize>("compact");
  const [layout, setLayout] = useState<{
    url: string;
    measuredSize: TurnstileSize;
    size: TurnstileSize;
  } | null>(null);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setMeasuredSize(sizeForWidth(element.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [failed, setFailed] = useState(false);
  const retrySeconds = Math.max(pauseSeconds, security.retrySeconds);
  // Use the same slot for the loading status and the embedded widget.
  const height =
    TURNSTILE_HEIGHT[
      layout?.url === url && layout.measuredSize === measuredSize
        ? layout.size
        : measuredSize
    ];
  const showFailure = failed || !url || security.blocked !== null;
  const canRetry = showFailure && retrySeconds === 0 && !security.loading;
  const retryLabel =
    retrySeconds > 0
      ? t("auth:verification.wait", { seconds: retrySeconds })
      : undefined;
  useEffect(() => {
    onToken(null);
    setFailed(false);
    if (!url) return;
    const origin = new URL(url).origin;
    const receive = (event: MessageEvent) => {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== origin
      )
        return;
      const result = parseRegistrationChallengeMessage(event.data, requestId);
      if (!result) return;
      if (result.status === "layout") {
        onToken(null); // A resized widget replaces any old proof.
        setLayout({
          url,
          measuredSize: sizeForWidth(container.current?.clientWidth ?? 0),
          size: result.size,
        });
        return;
      }
      onToken(result.status === "token" ? result.token : null);
      setFailed(result.status !== "token");
      if (result.status !== "token") markFailed();
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      onToken(null);
    };
  }, [onToken, requestId, url, markFailed]);
  return (
    <div ref={container} className="space-y-2">
      {url && ready ? (
        // Keep the frame non-scrolling even if the hosted document has older CSS.
        <iframe
          key={url}
          ref={frame}
          src={url}
          title={t("auth:register.botCheck.label")}
          className="block w-full border-0"
          style={{ height }}
          scrolling="no"
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          onError={() => {
            onToken(null);
            setFailed(true);
            markFailed();
          }}
        />
      ) : security.loading ? (
        <p
          role="status"
          className="flex items-center text-base text-text-secondary"
          style={url && retrySeconds === 0 ? { height } : undefined}
        >
          {t("common:status.loading")}
        </p>
      ) : null}
      {showFailure ? (
        <div className="flex min-h-11 items-center gap-1">
          <p role="alert" className="min-w-0 text-base text-status-error-fg">
            {t("auth:register.botCheck.error")}
          </p>
          <div className="flex min-w-16 shrink-0 justify-center">
            {retryLabel ? (
              <span
                role="timer"
                aria-label={retryLabel}
                className="whitespace-nowrap rounded-full bg-surface-subtle px-2 py-0.5 text-xs font-medium tabular-nums text-text-secondary"
              >
                <span aria-hidden="true">
                  {formatter.formatDuration(retrySeconds, {
                    unitDisplay: "narrow",
                  })}
                </span>
              </span>
            ) : canRetry ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="min-h-11 min-w-11"
                aria-label={t("auth:register.botCheck.retry")}
                onClick={() => {
                  onToken(null);
                  setRetry((value) => value + 1);
                  security.retry();
                }}
              >
                <RefreshCw aria-hidden="true" className="h-5 w-5" />
              </Button>
            ) : null}
          </div>
        </div>
      ) : retryLabel ? (
        <p className="text-sm leading-6 text-text-secondary">{retryLabel}</p>
      ) : null}
    </div>
  );
}
