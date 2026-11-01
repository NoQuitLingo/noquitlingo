import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEmailVerification } from "@lumoralingo/shared";
import { RegistrationChallenge } from "../../views/auth/RegistrationChallenge";

interface Props {
  scope: string;
  email: string;
  verified: boolean;
  required?: boolean;
  onVerified: () => Promise<unknown>;
}

export function EmailVerificationCard({
  scope,
  email,
  verified,
  required = false,
  onVerified,
}: Props) {
  const { t } = useI18n();
  const inputId = useId();
  const flow = useEmailVerification({
    scope,
    enabled: !verified,
    required,
    onVerified,
  });
  const latest = useRef({ flow, scope });
  useLayoutEffect(() => {
    latest.current = { flow, scope };
  }, [flow, scope]);
  const pendingSend = useRef<{ scope: string; current: () => boolean } | null>(
    null,
  );
  const [securityScope, setSecurityScope] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const showingSecurity = securityScope === scope;
  const onToken = useCallback((token: string | null) => {
    const pending = pendingSend.current;
    if (!token || !pending?.current() || pending.scope !== latest.current.scope)
      return;
    pendingSend.current = null;
    setSecurityScope(null);
    void latest.current.flow
      .send(token)
      .finally(() => setAttempt((value) => value + 1));
  }, []);
  if (verified || flow.verified) {
    return (
      <div className="space-y-3">
        <p role="status" className="text-sm text-status-success-fg">
          {t("auth:verification.verified")}
        </p>
        {required && !verified ? (
          <button
            type="button"
            disabled={flow.pending !== null}
            onClick={flow.reload}
            className="rounded-lg bg-action-primary-bg px-4 py-2 font-semibold text-action-primary-fg"
          >
            {t("common:actions.continue")}
          </button>
        ) : null}
      </div>
    );
  }
  if (!flow.visible) return null;
  const busy = flow.pending !== null;
  const failed =
    flow.feedback !== null &&
    flow.feedback !== "sent" &&
    flow.feedback !== "wait";
  return (
    <section
      aria-label={t("auth:verification.title")}
      className="rounded-xl border border-border-default bg-surface-card p-4 space-y-3"
    >
      <h3 className="font-semibold text-text-primary">
        {t("auth:verification.title")}
      </h3>
      <p className="text-sm text-text-secondary">
        {t("auth:verification.description", { email })}
      </p>
      {flow.statusFailed ? (
        <button
          type="button"
          onClick={flow.reload}
          className="text-sm font-semibold text-action-primary-bg"
        >
          {t("common:actions.retry")}
        </button>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void flow.confirm();
          }}
        >
          <button
            type="button"
            disabled={
              busy ||
              showingSecurity ||
              !flow.available ||
              flow.retrySeconds > 0
            }
            onClick={() => {
              if (flow.challengeSettings?.turnstile_required) {
                pendingSend.current = {
                  scope,
                  current: authService.captureRuntimeGuard(),
                };
                setSecurityScope(scope);
              } else void flow.send();
            }}
            className="rounded-lg border border-border-default px-3 py-2 text-sm font-semibold text-text-primary disabled:opacity-50"
          >
            {flow.pending === "send"
              ? t("common:status.loading")
              : t("auth:verification.send")}
          </button>
          {showingSecurity && flow.challengeSettings ? (
            <>
              <RegistrationChallenge
                key={scope}
                settings={flow.challengeSettings}
                attempt={attempt}
                onToken={onToken}
              />
              <button
                type="button"
                onClick={() => {
                  pendingSend.current = null;
                  setSecurityScope(null);
                }}
                className="text-sm text-text-secondary underline"
              >
                {t("common:actions.cancel")}
              </button>
            </>
          ) : null}
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label
                htmlFor={inputId}
                className="mb-1 block text-sm text-text-secondary"
              >
                {t("auth:verification.codeLabel")}
              </label>
              <input
                id={inputId}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                dir="ltr"
                maxLength={6}
                value={flow.code}
                onChange={(event) => flow.setCode(event.target.value)}
                disabled={busy}
                aria-describedby={`${inputId}-feedback`}
                className="w-40 rounded-lg border border-border-default bg-surface-raised px-3 py-2 font-mono text-text-primary"
              />
            </div>
            <button
              type="submit"
              disabled={
                busy ||
                flow.code.length !== 6 ||
                flow.confirmRetrySeconds > 0 ||
                flow.feedback === "exhausted"
              }
              className="rounded-lg bg-action-primary-bg px-3 py-2 font-semibold text-action-primary-fg disabled:opacity-50"
            >
              {flow.pending === "confirm"
                ? t("common:status.loading")
                : t("auth:verification.confirm")}
            </button>
          </div>
        </form>
      )}
      <div id={`${inputId}-feedback`}>
        {flow.feedback && flow.feedback !== "wait" ? (
          <p
            role={failed ? "alert" : "status"}
            className={
              failed
                ? "text-sm text-status-error-fg"
                : "text-sm text-text-secondary"
            }
          >
            {t(`auth:verification.${flow.feedback}`)}
          </p>
        ) : null}
        {!flow.available &&
        !busy &&
        !flow.statusFailed &&
        flow.feedback !== "unavailable" ? (
          <p role="status" className="text-sm text-text-secondary">
            {t("auth:verification.unavailable")}
          </p>
        ) : null}
        {!flow.available && !busy && !flow.statusFailed ? (
          <button
            type="button"
            onClick={flow.reload}
            className="min-h-11 text-sm font-semibold text-action-primary-bg"
          >
            {t("common:actions.retry")}
          </button>
        ) : null}
        {flow.attemptsRemaining !== undefined && flow.codeActive ? (
          <p className="text-sm text-text-muted">
            {t("auth:verification.attempts", {
              remaining: flow.attemptsRemaining,
            })}
          </p>
        ) : null}
        {flow.retrySeconds > 0 ? (
          <p className="text-sm text-text-muted">
            {t("auth:verification.wait", { seconds: flow.retrySeconds })}
          </p>
        ) : null}
        {flow.confirmRetrySeconds > 0 ? (
          <p className="text-sm text-text-muted">
            {t("auth:verification.codeWait", {
              seconds: flow.confirmRetrySeconds,
            })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
