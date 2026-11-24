import { useEffect, useId, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSecurityRetry } from "@lumoralingo/shared";
import {
  registrationChallengeUrl,
  parseRegistrationChallengeMessage,
  TURNSTILE_HEIGHT,
  type RegistrationStatus,
  type TurnstileSize,
} from "@lumoralingo/api";
import { Button } from "../../components/ui";

export function RegistrationChallenge({
  settings,
  attempt,
  onToken,
  pauseSeconds = 0,
}: {
  settings: RegistrationStatus;
  attempt: number;
  onToken: (token: string | null) => void;
  pauseSeconds?: number;
}) {
  const { t, formatter } = useI18n();
  const id = useId();
  const security = useSecurityRetry(id, attempt);
  const { failure: markFailed, ready: securityReady } = security;
  const ready = securityReady && pauseSeconds === 0;
  const [retry, setRetry] = useState(0);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  useEffect(() => {
    if (!url && securityReady) markFailed();
  }, [url, securityReady, markFailed]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [layout, setLayout] = useState<{
    url: string;
    size: TurnstileSize;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const retrySeconds = Math.max(pauseSeconds, security.retrySeconds);
  const showFailure = failed || !url || security.failed;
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
        setLayout({ url, size: result.size });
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
    <div className="space-y-2">
      {url && ready ? (
        <iframe
          key={url}
          ref={frame}
          src={url}
          title={t("auth:register.botCheck.label")}
          className="block w-full border-0"
          style={{
            height:
              TURNSTILE_HEIGHT[layout?.url === url ? layout.size : "compact"],
          }}
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          onError={() => {
            onToken(null);
            setFailed(true);
            markFailed();
          }}
        />
      ) : null}
      {security.loading ? (
        <p role="status" className="text-base text-text-secondary">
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
