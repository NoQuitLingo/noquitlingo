import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSecurityRetry } from "@lumoralingo/shared";
import {
  registrationChallengeUrl,
  parseRegistrationChallengeMessage,
  type RegistrationStatus,
} from "@lumoralingo/api";
import { authTextActionClass } from "../../components/layout/authFormStyles";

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
  const { t } = useI18n();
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
      const result = parseRegistrationChallengeMessage(event.data, requestId);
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
      <p className="text-base font-semibold text-text-primary">
        {t("auth:register.botCheck.label")}
      </p>
      {url && ready ? (
        <iframe
          key={url}
          ref={frame}
          src={url}
          title={t("auth:register.botCheck.label")}
          className="block h-36 w-[150px] max-w-full border-0"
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
      {security.retrySeconds > 0 ? (
        <p className="text-sm leading-6 text-text-secondary">
          {t("auth:verification.wait", { seconds: security.retrySeconds })}
        </p>
      ) : null}
      {security.loading ? (
        <p role="status" className="text-base text-text-secondary">
          {t("common:status.loading")}
        </p>
      ) : null}
      {failed || !url || security.failed ? (
        <button
          type="button"
          disabled={
            security.retrySeconds > 0 || security.loading || pauseSeconds > 0
          }
          className={`${authTextActionClass} -ms-2`}
          onClick={() => {
            onToken(null);
            setRetry((value) => value + 1);
            security.retry();
          }}
        >
          {t("auth:register.actions.retry")}
        </button>
      ) : null}
    </div>
  );
}
