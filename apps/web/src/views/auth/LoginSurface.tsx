import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ChevronDown, Cloud, Eye, EyeOff, Loader2, Server } from "lucide-react";
import { getServerHostLabel } from "@noquitlingo/shared";
import { useI18n } from "@noquitlingo/i18n/react";
import { authSubmitClass } from "../../components/layout/authFormStyles";
import {
  BackChevronIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { AccountsAndServersDialog } from "./AccountsAndServersDialog";
import { AuthEntryHeading } from "./AuthEntry";
import { SignInMethods, type ProviderSignIn } from "./ProviderSignInButtons";

export type LoginSurfaceMode = "normal" | "add-account" | "reauthenticate";

export type LoginSurfaceAccount = {
  backendBaseUrl: string;
  email: string;
  id: string;
};

export type LoginServerSettings = {
  backendBaseUrl: string;
  backendOverrideEnabled: boolean;
};

export type LoginSurfaceState = {
  activeSavedAccountId: string | null;
  advancedOpen: boolean;
  backendBaseUrl: string;
  backendOverrideEnabled: boolean;
  connectionError: string | null;
  defaultServerHost: string | null;
  emailSelected: boolean;
  providerOnlyRecovery?: boolean;
  desktopRecovery?: boolean;
  email: string;
  error: string | null;
  loading: boolean;
  mode: LoginSurfaceMode;
  password: string;
  registrationAllowed: boolean;
  requiresInvite: boolean;
  reviewOptionsForError: boolean;
  savedAccounts: LoginSurfaceAccount[];
  savedAccountError: string | null;
  switchingAccountId: string | null;
};

export type LoginSurfaceActions = {
  selectEmail: () => void;
  backToMethods: () => void;
  changeEmail: (value: string) => void;
  changePassword: (value: string) => void;
  closeAdvanced: () => void;
  openAccountManager: () => void;
  openAdvanced: () => void;
  openRegistration: () => void;
  saveServerSettings: (settings: LoginServerSettings) => void;
  submit: () => void;
  useSavedAccount: (accountId: string) => void;
};

export type LoginSurfaceProps = {
  actions: LoginSurfaceActions;
  state: LoginSurfaceState;
  provider?: ProviderSignIn;
};

function EmailSignInForm({ actions, state, provider }: LoginSurfaceProps) {
  const { t } = useI18n();
  const emailInputId = useId();
  const passwordInputId = useId();
  const emailErrorId = `${emailInputId}-error`;
  const passwordErrorId = `${passwordInputId}-error`;
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const busy = state.loading || Boolean(state.switchingAccountId);
  const emailMissing = validationAttempted && !state.email.trim();
  const passwordMissing = validationAttempted && !state.password;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;

    if (!state.email.trim() || !state.password) {
      setValidationAttempted(true);
      if (!state.email.trim()) {
        emailInputRef.current?.focus();
      } else {
        passwordInputRef.current?.focus();
      }
      return;
    }

    actions.submit();
  };

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-4">
        <div className="space-y-2">
          <label
            htmlFor={emailInputId}
            className="block text-sm font-semibold text-text-primary"
          >
            {t("auth:login.email.label")}
          </label>
          <div
            className={`flex min-h-[52px] items-center rounded-[13px] border bg-surface-raised px-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
              emailMissing ? "border-status-error-fg" : "border-border"
            }`}
          >
            <input
              ref={emailInputRef}
              name="username"
              dir="ltr"
              autoFocus={state.emailSelected}
              id={emailInputId}
              aria-label={t("auth:login.email.accessibilityLabel")}
              aria-invalid={emailMissing}
              aria-describedby={emailMissing ? emailErrorId : undefined}
              autoCapitalize="none"
              autoComplete="email"
              autoCorrect="off"
              inputMode="email"
              type="email"
              readOnly={state.desktopRecovery}
              value={state.email}
              onChange={(event) => actions.changeEmail(event.target.value)}
              placeholder={t("auth:login.email.placeholder")}
              className="h-[50px] min-w-0 flex-1 scroll-mt-10 bg-transparent text-base text-text-primary outline-none placeholder:text-text-disabled"
            />
          </div>
          {emailMissing ? (
            <p
              id={emailErrorId}
              aria-live="polite"
              className="px-0.5 text-xs leading-[18px] text-status-error-fg"
            >
              {t("auth:login.email.required")}
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <label
            htmlFor={passwordInputId}
            className="block text-sm font-semibold text-text-primary"
          >
            {t("auth:login.password.label")}
          </label>
          <div
            className={`flex min-h-[52px] items-center rounded-[13px] border bg-surface-raised ps-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
              passwordMissing ? "border-status-error-fg" : "border-border"
            }`}
          >
            <input
              ref={passwordInputRef}
              name="password"
              id={passwordInputId}
              aria-label={t("auth:login.password.label")}
              aria-invalid={passwordMissing}
              aria-describedby={passwordMissing ? passwordErrorId : undefined}
              autoComplete="current-password"
              type={passwordVisible ? "text" : "password"}
              value={state.password}
              onChange={(event) => actions.changePassword(event.target.value)}
              placeholder={t("auth:login.password.placeholder")}
              className="h-[50px] min-w-0 flex-1 scroll-mt-10 bg-transparent text-base text-text-primary outline-none placeholder:text-text-disabled"
            />
            <button
              type="button"
              aria-label={t(
                passwordVisible
                  ? "auth:login.password.hide"
                  : "auth:login.password.show",
              )}
              onClick={() => setPasswordVisible((visible) => !visible)}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            >
              {passwordVisible ? (
                <EyeOff className="h-[19px] w-[19px]" />
              ) : (
                <Eye className="h-[19px] w-[19px]" />
              )}
            </button>
          </div>
          {passwordMissing ? (
            <p
              id={passwordErrorId}
              aria-live="polite"
              className="px-0.5 text-xs leading-[18px] text-status-error-fg"
            >
              {t("auth:login.password.required")}
            </p>
          ) : null}
        </div>
      </div>

      {state.error ? (
        <div role="alert" className="text-sm leading-5 text-status-error-fg">
          <p>{state.error}</p>
          {state.reviewOptionsForError ? (
            <button
              type="button"
              onClick={actions.openAdvanced}
              className="mt-1 min-h-8 text-start text-xs font-bold text-text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            >
              {t("auth:login.actions.reviewOptions")}
            </button>
          ) : null}
        </div>
      ) : null}

      <button
        type="submit"
        aria-busy={state.loading && !provider?.pending}
        disabled={busy}
        className={authSubmitClass}
      >
        {state.loading && !provider?.pending ? (
          <>
            <Loader2
              aria-hidden="true"
              className="h-[18px] w-[18px] motion-safe:animate-spin"
            />
            {t("auth:login.actions.signingIn")}
          </>
        ) : (
          t("auth:login.actions.signIn")
        )}
      </button>
    </form>
  );
}

function Divider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3.5 text-center text-sm text-text-secondary">
      <span className="h-px flex-1 bg-border-default" />
      <span className="max-w-[80%]">{label}</span>
      <span className="h-px flex-1 bg-border-default" />
    </div>
  );
}

export function LoginSurface({ actions, state, provider }: LoginSurfaceProps) {
  const { t } = useI18n();
  const adding = state.mode === "add-account";
  const returning = state.mode === "reauthenticate";
  const picking = !returning && !state.emailSelected;
  const welcome = picking && !adding && !isDesktopRuntime();
  const showForm = !state.providerOnlyRecovery && !picking;
  const emailButton = useRef<HTMLButtonElement>(null);
  const wasOnEmail = useRef(state.emailSelected);
  useEffect(() => {
    if (wasOnEmail.current && picking) emailButton.current?.focus();
    wasOnEmail.current = state.emailSelected;
  }, [picking, state.emailSelected]);

  const busy = state.loading || Boolean(state.switchingAccountId);
  const title = returning
    ? "auth:session.signInAgain"
    : state.emailSelected
      ? "auth:login.actions.signInEmail"
      : adding
        ? "auth:login.title.addAccount"
        : "auth:login.actions.welcome";
  const host = state.backendOverrideEnabled
    ? getServerHostLabel(
        state.backendBaseUrl,
        t("auth:login.options.customServer"),
      )
    : state.defaultServerHost;
  // A default website can display its hostname without a custom override.
  const ServerIcon = state.backendOverrideEnabled ? Server : Cloud;
  const optionsId = useId();
  const serverId = useId();
  const promptId = useId();
  const signupPrompt = state.requiresInvite
    ? "auth:login.actions.haveInvite"
    : adding
      ? "auth:login.newAccount.addAccount"
      : "auth:login.actions.newHere";

  return (
    <section
      className={`flex w-full min-w-0 max-w-[400px] flex-col ${welcome ? "sign-in-welcome gap-3" : "gap-6"}`}
    >
      {state.emailSelected || adding || state.desktopRecovery ? (
        <button
          type="button"
          aria-label={t(
            state.emailSelected
              ? "auth:login.actions.allMethods"
              : state.desktopRecovery
                ? "common:actions.back"
                : "auth:login.actions.backToAccounts",
          )}
          disabled={busy}
          onClick={
            state.emailSelected
              ? actions.backToMethods
              : actions.openAccountManager
          }
          className="-mb-2 -ms-2.5 inline-flex min-h-12 min-w-12 items-center justify-center gap-1 self-start rounded-full px-2 text-sm text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
        >
          <BackChevronIcon
            aria-hidden="true"
            className="size-[23px] shrink-0"
          />
          {state.emailSelected ? t("auth:login.actions.allMethods") : null}
        </button>
      ) : null}

      <AuthEntryHeading
        title={t(title)}
        showBrand={!returning}
        stacked={welcome}
      >
        {state.desktopRecovery && host ? (
          <p dir="ltr" className="truncate text-[13px] text-text-secondary">
            {host}
          </p>
        ) : null}
        {returning ? (
          <p className="mx-auto max-w-xs text-[13px] leading-5 text-text-secondary">
            {t(
              state.desktopRecovery
                ? "auth:session.localAccessKept"
                : "auth:login.subtitle.returning",
            )}
          </p>
        ) : null}
      </AuthEntryHeading>

      {picking || (returning && provider) ? (
        <SignInMethods
          provider={provider}
          disabled={busy}
          onEmail={picking ? actions.selectEmail : undefined}
          emailRef={emailButton}
          welcome={welcome}
        />
      ) : null}

      {returning && provider && showForm ? (
        <Divider label={t("auth:social.or")} />
      ) : null}
      {showForm ? (
        <EmailSignInForm
          key={state.backendBaseUrl + String(state.backendOverrideEnabled)}
          state={state}
          actions={actions}
          provider={provider}
        />
      ) : null}

      {!state.desktopRecovery ? (
        <div
          className={`flex flex-col items-center ${welcome ? "welcome-footer gap-4" : "gap-3"}`}
        >
          {!welcome && picking && state.registrationAllowed ? (
            <div className="grid w-full gap-4">
              <Divider label={t(signupPrompt)} />
              <button
                type="button"
                disabled={busy}
                className="sign-in-action"
                onClick={actions.openRegistration}
              >
                <span>{t("auth:login.actions.createAccount")}</span>
                <ForwardArrowIcon
                  aria-hidden="true"
                  className="size-[18px] shrink-0"
                />
              </button>
            </div>
          ) : null}

          <button
            type="button"
            aria-haspopup="dialog"
            aria-labelledby={`${optionsId} ${serverId}`}
            aria-expanded={state.advancedOpen}
            disabled={busy}
            onClick={actions.openAdvanced}
            className="inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-lg px-2.5 text-[13px] text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
          >
            <ServerIcon aria-hidden="true" size={17} className="shrink-0" />
            <span id={optionsId} className="sr-only">
              {t("auth:login.options.accountsAndServers")}
            </span>
            <span id={serverId} dir="ltr" className="truncate">
              {host ?? t("auth:login.actions.cloud")}
            </span>
            <ChevronDown aria-hidden="true" size={15} className="shrink-0" />
          </button>
          {welcome && state.registrationAllowed ? (
            <button
              type="button"
              aria-label={t("auth:login.actions.createAccount")}
              aria-describedby={promptId}
              disabled={busy}
              className="group min-h-12 max-w-full rounded-lg px-1 text-balance text-center text-sm leading-[21px] text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg disabled:opacity-65"
              onClick={actions.openRegistration}
            >
              <span id={promptId} className="inline-block max-w-full">
                {t(signupPrompt)}
              </span>{" "}
              <span className="inline-block max-w-full font-medium text-text-link underline-offset-4 group-hover:underline">
                {t("auth:login.actions.createAccount")}
              </span>
            </button>
          ) : null}
          {state.advancedOpen ? (
            <AccountsAndServersDialog actions={actions} state={state} />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
