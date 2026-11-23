import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSecurityRetry } from "@lumoralingo/shared";
import {
  registrationChallengeUrl,
  parseRegistrationChallengeMessage,
  type RegistrationStatus,
} from "@lumoralingo/api";
import { Button } from "../../components/ui";
import { TURNSTILE_HEIGHT, TURNSTILE_LAYOUT_MESSAGE } from "./turnstileLayout";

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
    size: keyof typeof TURNSTILE_HEIGHT;
  } | null>(null);
  const [failed, setFailed] = useState(false);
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
      const data: unknown = event.data;
      if (
        data &&
        typeof data === "object" &&
        "type" in data &&
        data.type === TURNSTILE_LAYOUT_MESSAGE &&
        "requestId" in data &&
        data.requestId === requestId &&
        "size" in data &&
        (data.size === "normal" || data.size === "compact")
      ) {
        onToken(null); // A resized widget replaces any old proof.
        setLayout({ url, size: data.size });
        return;
      }
      const result = parseRegistrationChallengeMessage(data, requestId);
      if (!result) return;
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
      {failed || !url || security.failed ? (
        <p role="alert" className="text-base text-status-error-fg">
          {t("auth:register.botCheck.error")}
        </p>
      ) : null}
      {security.loading ? (
        <p role="status" className="text-base text-text-secondary">
          {t("common:status.loading")}
        </p>
      ) : null}
      {failed || !url || security.failed ? (
        <Button
          type="button"
          variant="outline"
          disabled={
            security.retrySeconds > 0 || security.loading || pauseSeconds > 0
          }
          className="min-h-11"
          onClick={() => {
            onToken(null);
            setRetry((value) => value + 1);
            security.retry();
          }}
        >
          {t("auth:register.actions.retry")}{" "}
          {security.retrySeconds > 0 ? (
            <span className="tabular-nums">
              {formatter.formatDuration(security.retrySeconds)}
            </span>
          ) : null}
        </Button>
      ) : null}
    </div>
  );
}
