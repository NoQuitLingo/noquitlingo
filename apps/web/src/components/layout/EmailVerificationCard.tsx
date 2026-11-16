import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEmailVerification } from "@lumoralingo/shared";
import { RegistrationChallenge } from "../../views/auth/RegistrationChallenge";
import { Dialog } from "../ui/Dialog";

interface Props {
  scope: string;
  email: string;
  verified: boolean;
  required?: boolean;
  presentation?: "card" | "status";
  onVerified: () => Promise<unknown>;
}

export function EmailVerificationStatus(
  props: Omit<Props, "required" | "presentation">,
) {
  return <EmailVerificationCard {...props} presentation="status" />;
}

export function EmailVerificationCard({
  scope,
  email,
  verified,
  required = false,
  presentation = "card",
  onVerified,
}: Props) {
  const { t } = useI18n();
  const inputId = useId();
  const compact = presentation === "status";
  const [open, setOpen] = useState(false);
  const [activated, setActivated] = useState(false);
  const flow = useEmailVerification({
    scope,
    enabled: !verified && (!compact || activated),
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
    if (compact) return null;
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
  if (!compact && !flow.visible) return null;
  const busy = flow.pending !== null;
  const failed =
    flow.feedback !== null &&
    flow.feedback !== "sent" &&
    flow.feedback !== "wait";
  if (compact) {
    const enteringCode = flow.challengeSettings !== null && flow.codeActive;
    const confirmDisabled =
      busy ||
      flow.code.length !== 6 ||
      flow.confirmRetrySeconds > 0 ||
      flow.feedback === "exhausted";
    return (
      <>
        <button
          type="button"
          aria-label={t("auth:verification.title")}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={t("auth:verification.title")}
          onClick={() => {
            setActivated(true);
            setOpen(true);
          }}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <CircleAlert aria-hidden="true" className="h-[18px] w-[18px]" />
        </button>
        <Dialog
          isOpen={open}
          title={t("auth:verification.title")}
          onClose={() => {
            pendingSend.current = null;
            setSecurityScope(null);
            setOpen(false);
          }}
          closeDisabled={flow.pending === "send" || flow.pending === "confirm"}
        >
          <div className="space-y-5">
            <p className="break-all text-sm text-text-secondary" dir="auto">
              {email}
            </p>
            {flow.pending === "status" ? (
              <p role="status" className="text-sm text-text-muted">
                {t("common:status.loading")}
              </p>
            ) : flow.statusFailed ? (
              <button
                type="button"
                onClick={flow.reload}
                className="min-h-11 font-semibold text-text-primary"
              >
                {t("common:actions.retry")}
              </button>
            ) : (
              <>
                {enteringCode ? (
                  <form
                    className="space-y-5"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!confirmDisabled) void flow.confirm();
                    }}
                  >
                    <div>
                      <label
                        htmlFor={inputId}
                        className="mb-2 block text-sm font-medium text-text-primary"
                      >
                        {t("auth:verification.codeLabel")}
                      </label>
                      <div className="group relative" dir="ltr">
                        <div
                          aria-hidden="true"
                          className="grid grid-cols-6 gap-2"
                        >
                          {Array.from({ length: 6 }, (_, index) => (
                            <span
                              key={index}
                              className={`flex h-14 min-w-0 items-center justify-center rounded-lg border bg-surface-card font-mono text-2xl text-text-primary ${
                                index === Math.min(flow.code.length, 5)
                                  ? "border-border-default group-focus-within:border-text-primary group-focus-within:ring-1 group-focus-within:ring-text-primary"
                                  : "border-border-default"
                              }`}
                            >
                              {flow.code[index] || ""}
                            </span>
                          ))}
                        </div>
                        <input
                          id={inputId}
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          autoFocus
                          maxLength={6}
                          value={flow.code}
                          onChange={(event) => flow.setCode(event.target.value)}
                          disabled={busy}
                          aria-invalid={
                            flow.feedback === "invalid" ||
                            flow.feedback === "exhausted"
                          }
                          aria-describedby={`${inputId}-feedback`}
                          className="absolute inset-0 h-full w-full rounded-lg bg-transparent text-transparent caret-transparent outline-none selection:bg-transparent"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={confirmDisabled}
                      className="min-h-11 w-full rounded-xl bg-action-primary-bg px-4 py-3 text-sm font-semibold text-action-primary-fg disabled:opacity-50"
                    >
                      {flow.pending === "confirm"
                        ? t("common:status.loading")
                        : t("auth:verification.confirm")}
                    </button>
                  </form>
                ) : null}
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
                  className={
                    enteringCode
                      ? "min-h-11 w-full text-sm font-medium text-text-secondary disabled:opacity-50"
                      : "min-h-11 w-full rounded-xl bg-action-primary-bg px-4 py-3 text-sm font-semibold text-action-primary-fg disabled:opacity-50"
                  }
                >
                  {flow.pending === "send"
                    ? t("common:status.loading")
                    : flow.retrySeconds > 0
                      ? t("auth:verification.wait", {
                          seconds: flow.retrySeconds,
                        })
                      : t(
                          enteringCode
                            ? "auth:verification.resend"
                            : "auth:verification.send",
                        )}
                </button>
                {showingSecurity && flow.challengeSettings ? (
                  <RegistrationChallenge
                    key={scope}
                    settings={flow.challengeSettings}
                    attempt={attempt}
                    onToken={onToken}
                  />
                ) : null}
              </>
            )}
            <div id={`${inputId}-feedback`} className="space-y-2 text-sm">
              {flow.feedback && flow.feedback !== "wait" ? (
                <p
                  role={failed ? "alert" : "status"}
                  className={
                    failed ? "text-status-error-fg" : "text-text-secondary"
                  }
                >
                  {t(`auth:verification.${flow.feedback}`)}
                </p>
              ) : null}
              {!flow.available && !busy && !flow.statusFailed ? (
                <>
                  {flow.feedback !== "unavailable" ? (
                    <p role="status">{t("auth:verification.unavailable")}</p>
                  ) : null}
                  <button
                    type="button"
                    onClick={flow.reload}
                    className="min-h-11 font-semibold text-text-primary"
                  >
                    {t("common:actions.retry")}
                  </button>
                </>
              ) : null}
              {flow.confirmRetrySeconds > 0 ? (
                <p className="text-text-muted">
                  {t("auth:verification.codeWait", {
                    seconds: flow.confirmRetrySeconds,
                  })}
                </p>
              ) : null}
            </div>
          </div>
        </Dialog>
      </>
    );
  }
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
