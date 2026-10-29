import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  registrationChallengeUrl,
  parseRegistrationChallengeMessage,
  type RegistrationStatus,
} from "@lumoralingo/api";

export function RegistrationChallenge({
  settings,
  attempt,
  onToken,
}: {
  settings: RegistrationStatus;
  attempt: number;
  onToken: (token: string | null) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [retry, setRetry] = useState(0);
  const requestId = `${id}-${attempt}-${retry}`;
  const url = registrationChallengeUrl(settings, requestId);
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
      setFailed(result.status === "error");
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      onToken(null);
    };
  }, [onToken, requestId, url]);
  return (
    <section className="space-y-2 text-center">
      <p className="text-sm text-text-secondary">
        {t("auth:register.botCheck.label")}
      </p>
      {url ? (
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
          }}
        />
      ) : null}
      {failed || !url ? (
        <p role="alert" className="text-sm text-status-error-fg">
          {t("auth:register.botCheck.error")}
        </p>
      ) : null}
      <button
        type="button"
        className="text-sm text-action-primary-bg underline"
        onClick={() => {
          onToken(null);
          setRetry((value) => value + 1);
        }}
      >
        {t("auth:register.actions.retry")}
      </button>
    </section>
  );
}
