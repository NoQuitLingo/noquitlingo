import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { authService } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEmailVerification } from "@lumoralingo/shared";
import { RegistrationChallenge } from "../../views/auth/RegistrationChallenge";
import { Dialog } from "../ui/Dialog";
import { AuthPanel } from "./AuthPageFrame";
import {
  authInputClass,
  authSubmitClass,
  authTextActionClass,
} from "./authFormStyles";

interface Props {
  scope: string;
  email: string;
  verified: boolean;
  required?: boolean;
  presentation?: "card" | "status";
  headingAs?: "h1" | "h2";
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
  headingAs: Heading = "h2",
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
  const headingId = `${inputId}-heading`;
  if (verified || flow.verified) {
    if (compact) return null;
    return (
      <AuthPanel aria-labelledby={headingId} className="space-y-5">
        <Heading id={headingId} className="text-2xl font-bold leading-tight">
          {t("auth:verification.verified")}
        </Heading>
        {required && !verified ? (
          <button
            type="button"
            disabled={flow.pending !== null}
            onClick={flow.reload}
            className={authSubmitClass}
          >
            {t("common:actions.continue")}
          </button>
        ) : null}
      </AuthPanel>
    );
  }
  if (!compact && !required && !flow.visible) return null;

  const busy = flow.pending !== null;
  const failed =
    flow.feedback !== null &&
    flow.feedback !== "sent" &&
    flow.feedback !== "wait";
  const enteringCode = flow.challengeSettings !== null && flow.codeActive;
  const confirmDisabled =
    busy ||
    flow.code.length !== 6 ||
    flow.confirmRetrySeconds > 0 ||
    flow.feedback === "exhausted";
  const sendDisabled =
    busy || showingSecurity || !flow.available || flow.retrySeconds > 0;
  const requestCode = () => {
    if (flow.challengeSettings?.turnstile_required) {
      pendingSend.current = {
        scope,
        current: authService.captureRuntimeGuard(),
      };
      setSecurityScope(scope);
    } else void flow.send();
  };
  const cancelChallenge = () => {
    pendingSend.current = null;
    setSecurityScope(null);
  };

  if (compact) {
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
            cancelChallenge();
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
                  disabled={sendDisabled}
                  onClick={requestCode}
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
  const invalidCode = flow.feedback === "invalid";
  const codeHelpId = `${inputId}-help`;
  const sendWaitId = `${inputId}-send-wait`;
  return (
    <AuthPanel aria-labelledby={headingId} className="space-y-5">
      <header className="space-y-2">
        <Heading id={headingId} className="text-2xl font-bold leading-tight">
          {t("auth:verification.title")}
        </Heading>
        <p className="text-base leading-relaxed text-text-secondary [overflow-wrap:anywhere]">
          {t("auth:verification.description", {
            email: `\u2068${email}\u2069`,
          })}
        </p>
      </header>
      {flow.statusFailed ? (
        <div className="space-y-3">
          <p role="alert" className="text-base text-status-error-fg">
            {t("auth:verification.failed")}
          </p>
          <button
            type="button"
            onClick={flow.reload}
            className={authSubmitClass}
          >
            {t("common:actions.retry")}
          </button>
        </div>
      ) : !flow.challengeSettings ? (
        <p role="status" className="text-base text-text-secondary">
          {t("common:status.loading")}
        </p>
      ) : (
        <>
          {enteringCode ? (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!confirmDisabled) void flow.confirm();
              }}
            >
              <div className="space-y-1.5">
                <label
                  htmlFor={inputId}
                  className="block text-base font-semibold"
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
                  aria-invalid={invalidCode || undefined}
                  aria-describedby={codeHelpId}
                  className={`${authInputClass} font-mono tracking-widest`}
                />
                <div
                  id={codeHelpId}
                  className="space-y-1 text-sm leading-6 text-text-secondary"
                >
                  {invalidCode ? (
                    <p role="alert" className="text-status-error-fg">
                      {t("auth:verification.invalid")}
                    </p>
                  ) : (
                    <p>{t("auth:verification.sent")}</p>
                  )}
                  {flow.attemptsRemaining !== undefined ? (
                    <p>
                      {t("auth:verification.attempts", {
                        remaining: flow.attemptsRemaining,
                      })}
                    </p>
                  ) : null}
                  {flow.confirmRetrySeconds > 0 ? (
                    <p>
                      {t("auth:verification.codeWait", {
                        seconds: flow.confirmRetrySeconds,
                      })}
                    </p>
                  ) : null}
                </div>
              </div>
              <button
                type="submit"
                disabled={confirmDisabled}
                className={authSubmitClass}
              >
                {flow.pending === "confirm"
                  ? t("common:status.loading")
                  : t("auth:verification.confirm")}
              </button>
            </form>
          ) : null}
          <div
            className={
              enteringCode
                ? "space-y-2 border-t border-border-default pt-2"
                : "space-y-2"
            }
          >
            <div
              className={
                enteringCode
                  ? "flex flex-wrap items-center gap-x-3"
                  : "space-y-2"
              }
            >
              <button
                type="button"
                disabled={sendDisabled}
                aria-describedby={
                  flow.retrySeconds > 0 ? sendWaitId : undefined
                }
                onClick={requestCode}
                className={
                  enteringCode
                    ? `${authTextActionClass} -ms-2`
                    : authSubmitClass
                }
              >
                {flow.pending === "send"
                  ? t("common:status.loading")
                  : t(
                      enteringCode
                        ? "auth:verification.resend"
                        : "auth:verification.send",
                    )}
              </button>
              {flow.retrySeconds > 0 ? (
                <p
                  id={sendWaitId}
                  className="text-sm leading-6 text-text-secondary"
                >
                  {t("auth:verification.wait", { seconds: flow.retrySeconds })}
                </p>
              ) : null}
            </div>
            {showingSecurity ? (
              <>
                <RegistrationChallenge
                  key={scope}
                  settings={flow.challengeSettings}
                  attempt={attempt}
                  onToken={onToken}
                />
                <button
                  type="button"
                  onClick={cancelChallenge}
                  className={authTextActionClass}
                >
                  {t("common:actions.cancel")}
                </button>
              </>
            ) : null}
            {flow.feedback === "failed" || flow.feedback === "exhausted" ? (
              <p role="alert" className="text-base text-status-error-fg">
                {t(`auth:verification.${flow.feedback}`)}
              </p>
            ) : null}
            {flow.feedback === "unavailable" || (!flow.available && !busy) ? (
              <p role="alert" className="text-base text-text-secondary">
                {t("auth:verification.unavailable")}
              </p>
            ) : null}
            {!flow.available && !busy ? (
              <button
                type="button"
                onClick={flow.reload}
                className={authTextActionClass}
              >
                {t("common:actions.retry")}
              </button>
            ) : null}
          </div>
        </>
      )}
    </AuthPanel>
  );
}
