import { useId } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { useEmailVerification } from "@lumoralingo/shared";

interface Props {
  scope: string;
  email: string;
  verified: boolean;
  onVerified: () => Promise<unknown>;
}

export function EmailVerificationCard({
  scope,
  email,
  verified,
  onVerified,
}: Props) {
  const { t } = useI18n();
  const inputId = useId();
  const flow = useEmailVerification({ scope, enabled: !verified, onVerified });
  if (verified || flow.verified) {
    return (
      <p role="status" className="text-sm text-status-success-fg">
        {t("auth:verification.verified")}
      </p>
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
            disabled={busy || flow.retrySeconds > 0}
            onClick={() => void flow.send()}
            className="rounded-lg border border-border-default px-3 py-2 text-sm font-semibold text-text-primary disabled:opacity-50"
          >
            {flow.pending === "send"
              ? t("common:status.loading")
              : t("auth:verification.send")}
          </button>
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
                className="w-40 rounded-lg border border-border-default bg-surface-raised px-3 py-2 font-mono text-text-primary"
              />
            </div>
            <button
              type="submit"
              disabled={busy || flow.code.length !== 6}
              className="rounded-lg bg-action-primary-bg px-3 py-2 font-semibold text-action-primary-fg disabled:opacity-50"
            >
              {flow.pending === "confirm"
                ? t("common:status.loading")
                : t("auth:verification.confirm")}
            </button>
          </div>
        </form>
      )}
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
      {flow.retrySeconds > 0 ? (
        <p className="text-sm text-text-muted">
          {t("auth:verification.wait", { seconds: flow.retrySeconds })}
        </p>
      ) : null}
    </section>
  );
}
