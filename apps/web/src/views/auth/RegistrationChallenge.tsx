import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSecurityRetry } from "@lumoralingo/shared";
import {
  registrationChallengeUrl,
  parseRegistrationChallengeMessage,
  type RegistrationStatus,
} from "@lumoralingo/api";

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
  const ready = security.ready && pauseSeconds === 0;
  const [retry, setRetry] = useState(0);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
  useEffect(() => {
    if (!url && security.ready) security.failure();
  }, [url, security.ready, security.failure]);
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
      if (result.status !== "token") security.failure();
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      onToken(null);
    };
  }, [onToken, requestId, url, security.failure]);
  return (
    <section className="space-y-2 text-center">
      <p className="text-sm text-text-secondary">
        {t("auth:register.botCheck.label")}
      </p>
      {url && ready ? (
        <iframe
          key={url}
          ref={frame}
          src={url}
          title={t("auth:register.botCheck.label")}
          className="h-[170px] w-full border-0"
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          onError={() => {
            onToken(null);
            setFailed(true);
            security.failure();
          }}
        />
      ) : null}
      {failed || !url || security.failed ? (
        <p role="alert" className="text-sm text-status-error-fg">
          {t("auth:register.botCheck.error")}
        </p>
      ) : null}
      {security.retrySeconds > 0 ? (
        <p className="text-sm text-text-muted">
          {t("auth:verification.wait", { seconds: security.retrySeconds })}
        </p>
      ) : null}
      {security.loading ? (
        <p role="status" className="text-sm text-text-muted">
          {t("common:status.loading")}
        </p>
      ) : null}
      {failed || !url || security.failed ? (
        <button
          type="button"
          disabled={
            security.retrySeconds > 0 || security.loading || pauseSeconds > 0
          }
          className="text-sm text-action-primary-bg underline disabled:opacity-50"
          onClick={() => {
            onToken(null);
            setRetry((value) => value + 1);
            security.retry();
          }}
        >
          {t("auth:register.actions.retry")}
        </button>
      ) : null}
    </section>
  );
}
