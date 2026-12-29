import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { ApiError, authService, type SocialProvider } from "@noquitlingo/api";
import type { MessageKey } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { signupInviteErrorKey } from "@noquitlingo/shared";
import {
  authInputBaseClass,
  authSubmitBaseClass,
} from "../../components/layout/authFormStyles";
import { useToast } from "../../components/ui/Toast";
import { AuthEntryFrame, AuthEntryHeading } from "./AuthEntry";
import { SignupLegalNotice } from "./SignupLegalNotice";

export type SignupInvitationProps = {
  origin: string;
  provider?: SocialProvider;
  rejected?: boolean;
  onCancel: () => void;
  onSubmit: (code: string, signal: AbortSignal) => void | Promise<void>;
};

export function SignupInvitationEntry({
  origin,
  provider,
  rejected = false,
  onCancel,
  onSubmit,
}: SignupInvitationProps) {
  const { t } = useI18n();
  const { addToast } = useToast();
  const [choosing, setChoosing] = useState(Boolean(provider && !rejected));
  const [value, setValue] = useState("");
  const [error, setError] = useState<MessageKey | null>(
    rejected ? "auth:register.errors.invalidInvitation" : null,
  );
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [origin]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = value.trim();
    if (!code || request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = authService.captureRuntimeGuard();
    request.current = controller;
    setError(null);
    setBusy(true);
    try {
      // A verified provider continuation checks and redeems in one transaction.
      // Checking a code before method selection never reserves or spends it.
      if (!provider) {
        await authService.checkSignupInvitation(
          origin,
          { invitation_code: code },
          signal,
        );
      }
      if (!signal.aborted && current()) await onSubmit(code, signal);
    } catch (failure) {
      if (signal.aborted || !current()) return;
      const key = signupInviteErrorKey(failure);
      if (key) {
        setValue("");
        setError(key);
        input.current?.focus();
      } else {
        const seconds =
          failure instanceof ApiError
            ? Number(failure.params?.retry_after_seconds)
            : 0;
        addToast(
          seconds > 0
            ? t("auth:verification.wait", { seconds })
            : t("auth:register.errors.statusCheckFailed"),
          "warning",
        );
      }
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  };

  const label = t("auth:register.invitationLabel");
  const primary = `${authSubmitBaseClass} min-h-[52px] rounded-[14px] text-base font-bold disabled:opacity-50`;
  return (
    <AuthEntryFrame>
      <section className="mx-auto grid min-w-0 gap-5 px-1">
        <AuthEntryHeading
          invitation={!choosing}
          title={t(
            choosing ? "auth:social.noAccountTitle" : "auth:social.inviteTitle",
          )}
        >
          {provider ? (
            <p className="text-balance pt-1 text-[15px] leading-[22px] text-text-secondary">
              {t(
                choosing
                  ? "auth:social.noAccountDetail"
                  : "auth:social.inviteDetail",
                {
                  provider: provider === "apple" ? "Apple" : "Google",
                },
              )}
            </p>
          ) : null}
        </AuthEntryHeading>
        {choosing ? (
          <button
            type="button"
            className={primary}
            onClick={() => setChoosing(false)}
          >
            {t("auth:login.actions.createAccount")}
          </button>
        ) : (
          <form onSubmit={submit} className="grid gap-5" autoComplete="off">
            <div className="space-y-2">
              <input
                ref={input}
                type="password"
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                maxLength={64}
                aria-label={label}
                placeholder={label}
                aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                className={`${authInputBaseClass} min-h-[54px] rounded-[14px] border-border-default bg-surface-raised px-4`}
                readOnly={busy}
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  setError(null);
                }}
              />
              {error ? (
                <p
                  id={errorId}
                  role="alert"
                  className="text-sm leading-5 text-status-error-fg"
                >
                  {t(error)}
                </p>
              ) : null}
            </div>
            <button
              type="submit"
              aria-busy={busy}
              disabled={busy || !value.trim()}
              className={primary}
            >
              {busy ? (
                <Loader2
                  aria-hidden="true"
                  className="size-5 motion-safe:animate-spin"
                />
              ) : null}
              {t(
                provider
                  ? "auth:login.actions.createAccount"
                  : "common:actions.continue",
              )}
            </button>
            {provider ? <SignupLegalNotice /> : null}
          </form>
        )}
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="min-h-11 justify-self-center rounded-lg px-3 text-[15px] text-text-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
        >
          {t(
            provider ? "auth:social.tryAnotherMethod" : "common:actions.cancel",
          )}
        </button>
      </section>
    </AuthEntryFrame>
  );
}
