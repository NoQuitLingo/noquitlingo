import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Eye,
  EyeOff,
  Loader2,
  Settings2,
  X,
} from "lucide-react";
import { validateBackendOriginInput } from "@lumoralingo/shared";

export type LoginSurfaceMode = "normal" | "add-account";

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
  email: string;
  error: string | null;
  loading: boolean;
  mode: LoginSurfaceMode;
  password: string;
  registrationAllowed: boolean;
  reviewOptionsForError: boolean;
  savedAccounts: LoginSurfaceAccount[];
  savedAccountError: string | null;
  switchingAccountId: string | null;
};

export type LoginSurfaceActions = {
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
};

type ServerOptionProps = {
  description: string;
  label: string;
  onSelect: () => void;
  selected: boolean;
};

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getServerHost(value: string): string {
  const trimmed = value.trim();
  try {
    return new URL(trimmed).hostname || trimmed;
  } catch {
    return trimmed;
  }
}

function ErrorNotice({
  children,
  compact = false,
}: {
  children: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      aria-live="polite"
      className={`flex items-start gap-2.5 border border-status-error-border bg-status-error-bg text-status-error-fg ${
        compact ? "rounded-xl px-3 py-2.5" : "rounded-[14px] px-3.5 py-3"
      }`}
    >
      <span
        aria-hidden="true"
        className="mt-[5px] h-[7px] w-[7px] shrink-0 rounded-full bg-status-error-fg"
      />
      <div className="min-w-0 flex-1 text-xs font-bold leading-[18px]">
        {children}
      </div>
    </div>
  );
}

function ServerOption({
  description,
  label,
  onSelect,
  selected,
}: ServerOptionProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-label={label}
      aria-checked={selected}
      onClick={onSelect}
      className="flex min-h-[66px] w-full items-center gap-3.5 border-b border-border-subtle px-4 py-3 text-left last:border-b-0 hover:bg-surface-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold leading-5 text-text-primary">
          {label}
        </span>
        <span className="mt-0.5 block text-xs leading-[18px] text-text-muted">
          {description}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border-[1.5px] ${
          selected
            ? "border-action-primary-bg bg-action-primary-bg text-text-inverse"
            : "border-border-strong text-transparent"
        }`}
      >
        <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
      </span>
    </button>
  );
}

function useDialogFocus(open: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    const previousFocus = document.activeElement as HTMLElement | null;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      const firstFocusable =
        dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      (firstFocusable ?? dialogRef.current)?.focus();
    }, 0);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ??
          [],
      );
      if (focusable.length === 0) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousBodyOverflow;
      previousFocus?.focus();
    };
  }, [open]);

  return dialogRef;
}

function AdvancedSignInDialog({ actions, state }: LoginSurfaceProps) {
  const titleId = useId();
  const descriptionId = useId();
  const [draftBackendBaseUrl, setDraftBackendBaseUrl] = useState(
    state.backendBaseUrl,
  );
  const [draftBackendOverrideEnabled, setDraftBackendOverrideEnabled] =
    useState(state.backendOverrideEnabled);
  const [serverUrlTouched, setServerUrlTouched] = useState(false);
  const dialogRef = useDialogFocus(state.advancedOpen, actions.closeAdvanced);

  useEffect(() => {
    if (!state.advancedOpen) return;
    setDraftBackendBaseUrl(state.backendBaseUrl);
    setDraftBackendOverrideEnabled(state.backendOverrideEnabled);
    setServerUrlTouched(false);
  }, [state.advancedOpen, state.backendBaseUrl, state.backendOverrideEnabled]);

  if (!state.advancedOpen || typeof document === "undefined") return null;

  const serverSettingsChanged =
    draftBackendOverrideEnabled !== state.backendOverrideEnabled ||
    (draftBackendOverrideEnabled &&
      draftBackendBaseUrl.trim() !== state.backendBaseUrl.trim());
  const backendOriginResult = validateBackendOriginInput(draftBackendBaseUrl);
  const validationError =
    draftBackendOverrideEnabled && "reason" in backendOriginResult
      ? backendOriginResult.reason === "empty"
        ? "Enter the URL for your self-hosted server."
        : "Enter an origin such as https://learn.example.com — without /api."
      : null;
  const draftError = serverUrlTouched ? validationError : null;
  const visibleConnectionError =
    draftError ?? (!serverSettingsChanged ? state.connectionError : null);
  const canSaveServer =
    serverSettingsChanged &&
    (!draftBackendOverrideEnabled || backendOriginResult.ok);

  const handleSaveServer = () => {
    if (!canSaveServer) return;

    actions.saveServerSettings({
      backendOverrideEnabled: draftBackendOverrideEnabled,
      backendBaseUrl:
        draftBackendOverrideEnabled && backendOriginResult.ok
          ? backendOriginResult.origin
          : state.backendBaseUrl,
    });
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-end justify-center sm:items-center sm:p-4">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-text-primary/55 backdrop-blur-sm"
        data-testid="advanced-sign-in-backdrop"
        onMouseDown={actions.closeAdvanced}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[28px] border border-border-subtle bg-surface-raised shadow-2xl outline-none sm:rounded-[28px]"
      >
        <div className="flex items-center border-b border-border-subtle px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="font-serif text-[21px] font-bold leading-7 tracking-tight text-text-primary"
            >
              Sign-in options
            </h2>
            <p id={descriptionId} className="sr-only">
              Review saved accounts and choose the server used for email
              sign-in.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close sign-in options"
            onClick={actions.closeAdvanced}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-subtle text-text-secondary hover:bg-surface-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
          >
            <X className="h-[21px] w-[21px]" />
          </button>
        </div>

        <div className="custom-scrollbar flex-1 space-y-6 overflow-y-auto px-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-5">
          {state.savedAccounts.length > 0 || state.savedAccountError ? (
            <section
              className="space-y-3"
              aria-labelledby={`${titleId}-accounts`}
            >
              <div className="space-y-1 px-0.5">
                <h3
                  id={`${titleId}-accounts`}
                  className="text-[15px] font-bold leading-5 text-text-primary"
                >
                  Accounts on this device
                </h3>
                <p className="text-xs leading-[18px] text-text-secondary">
                  Choose a saved session.
                </p>
              </div>

              {state.savedAccountError ? (
                <ErrorNotice>{state.savedAccountError}</ErrorNotice>
              ) : null}

              {state.savedAccounts.length > 0 ? (
                <div className="overflow-hidden rounded-[17px] border border-border bg-surface-card">
                  {state.savedAccounts.map((account) => {
                    const isActive = account.id === state.activeSavedAccountId;
                    const isSwitching = state.switchingAccountId === account.id;
                    const isDisabled =
                      Boolean(state.switchingAccountId) || state.loading;
                    const accountHost = getServerHost(account.backendBaseUrl);
                    const accountAction = isSwitching
                      ? "Switching to"
                      : isActive
                        ? "Continue"
                        : "Use";
                    const accountStatus = isSwitching
                      ? "Switching"
                      : isActive
                        ? "Current account"
                        : "Saved account";

                    return (
                      <button
                        type="button"
                        key={account.id}
                        aria-label={`${accountAction} ${account.email}. Server ${accountHost}. ${accountStatus}.`}
                        aria-busy={isSwitching}
                        disabled={isDisabled}
                        onClick={() => actions.useSavedAccount(account.id)}
                        className="flex min-h-[74px] w-full items-center gap-3 border-b border-border-subtle px-4 py-3 text-left last:border-b-0 hover:bg-surface-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-55"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-bold leading-[18px] text-text-primary">
                            {account.email}
                          </span>
                          <span className="mt-1 flex min-w-0 items-center gap-2">
                            <span className="truncate text-xs leading-[18px] text-text-muted">
                              {accountHost}
                            </span>
                            {isActive ? (
                              <span className="shrink-0 rounded-full bg-action-primary-bg/10 px-2 py-0.5 text-xs font-bold leading-4 text-text-secondary">
                                Current
                              </span>
                            ) : null}
                          </span>
                        </span>
                        {isSwitching ? (
                          <Loader2
                            aria-hidden="true"
                            className="h-[18px] w-[18px] shrink-0 animate-spin text-text-secondary"
                          />
                        ) : (
                          <ArrowRight
                            aria-hidden="true"
                            className="h-[18px] w-[18px] shrink-0 text-text-muted"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="space-y-3" aria-labelledby={`${titleId}-server`}>
            <div className="space-y-1 px-0.5">
              <h3
                id={`${titleId}-server`}
                className="text-[15px] font-bold leading-5 text-text-primary"
              >
                Server for email sign-in
              </h3>
              <p className="text-xs leading-[18px] text-text-secondary">
                Choose where manual email sign-in sends your credentials.
              </p>
            </div>

            <div
              role="radiogroup"
              aria-label="Server for email sign-in"
              className="overflow-hidden rounded-[17px] border border-border bg-surface-card"
            >
              <ServerOption
                description="Recommended for most learners"
                label="LumoraLingo service"
                onSelect={() => {
                  setDraftBackendOverrideEnabled(false);
                  setServerUrlTouched(false);
                }}
                selected={!draftBackendOverrideEnabled}
              />
              <ServerOption
                description="Connect to a self-hosted server"
                label="Self-hosted server"
                onSelect={() => {
                  setDraftBackendOverrideEnabled(true);
                  setServerUrlTouched(false);
                }}
                selected={draftBackendOverrideEnabled}
              />
            </div>

            {draftBackendOverrideEnabled ? (
              <div className="space-y-2 pt-0.5">
                <label
                  htmlFor={`${titleId}-server-url`}
                  className="block text-[13px] font-bold leading-[18px] text-text-primary"
                >
                  Server URL
                </label>
                <div
                  className={`flex min-h-[52px] items-center rounded-[13px] border bg-surface-raised px-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
                    draftError ? "border-status-error-fg" : "border-border"
                  }`}
                >
                  <input
                    id={`${titleId}-server-url`}
                    aria-label="Server URL"
                    aria-invalid={Boolean(draftError)}
                    autoCapitalize="none"
                    autoCorrect="off"
                    inputMode="url"
                    type="url"
                    value={draftBackendBaseUrl}
                    onChange={(event) => {
                      setDraftBackendBaseUrl(event.target.value);
                      setServerUrlTouched(false);
                    }}
                    onBlur={() => setServerUrlTouched(true)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        setServerUrlTouched(true);
                        handleSaveServer();
                      }
                    }}
                    placeholder="https://your-domain.com"
                    className="h-[50px] min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-disabled"
                  />
                </div>
                <p className="px-0.5 text-xs leading-[18px] text-text-muted">
                  Enter the origin only — do not include /api.
                </p>
              </div>
            ) : null}

            {visibleConnectionError ? (
              <ErrorNotice compact>{visibleConnectionError}</ErrorNotice>
            ) : null}

            <button
              type="button"
              disabled={!canSaveServer}
              onClick={handleSaveServer}
              className="flex min-h-[50px] w-full items-center justify-center rounded-[13px] border border-transparent bg-action-primary-bg px-4 py-3 text-sm font-bold text-text-inverse hover:bg-action-primary-bg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-raised disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-subtle disabled:text-text-disabled"
            >
              Save server
            </button>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function LoginSurface({ actions, state }: LoginSurfaceProps) {
  const emailInputId = useId();
  const passwordInputId = useId();
  const emailErrorId = `${emailInputId}-error`;
  const passwordErrorId = `${passwordInputId}-error`;
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const isAddAccountMode = state.mode === "add-account";
  const emailMissing = validationAttempted && !state.email.trim();
  const passwordMissing = validationAttempted && !state.password;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state.loading) return;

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

  const configuredServerHost =
    state.backendOverrideEnabled && state.backendBaseUrl.trim()
      ? getServerHost(state.backendBaseUrl)
      : null;

  return (
    <>
      <section className="flex w-full max-w-[400px] flex-col gap-7">
        {isAddAccountMode ? (
          <div className="-mb-2 min-h-12">
            <button
              type="button"
              aria-label="Back to account manager"
              onClick={actions.openAccountManager}
              className="-ml-2.5 flex h-12 w-12 items-center justify-center rounded-full text-text-secondary hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            >
              <ChevronLeft className="h-[23px] w-[23px]" />
            </button>
          </div>
        ) : null}

        <header className="space-y-1.5 text-center">
          <h1 className="font-serif text-[28px] font-bold leading-[37px] tracking-[-0.5px] text-text-primary">
            {isAddAccountMode ? "Welcome" : "Welcome back"}
          </h1>
          <p className="mx-auto max-w-xs text-[13px] leading-5 text-text-secondary">
            {isAddAccountMode
              ? "Sign in with another account on this device."
              : "Continue where you left off."}
          </p>
        </header>

        <form noValidate onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor={emailInputId}
                className="block text-[13px] font-bold leading-[18px] text-text-primary"
              >
                Email
              </label>
              <div
                className={`flex min-h-[52px] items-center rounded-[13px] border bg-surface-raised px-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
                  emailMissing ? "border-status-error-fg" : "border-border"
                }`}
              >
                <input
                  ref={emailInputRef}
                  id={emailInputId}
                  aria-label="Email Address"
                  aria-invalid={emailMissing}
                  aria-describedby={emailMissing ? emailErrorId : undefined}
                  autoCapitalize="none"
                  autoComplete="email"
                  autoCorrect="off"
                  inputMode="email"
                  type="email"
                  value={state.email}
                  onChange={(event) => actions.changeEmail(event.target.value)}
                  placeholder="name@example.com"
                  className="h-[50px] min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-disabled"
                />
              </div>
              {emailMissing ? (
                <p
                  id={emailErrorId}
                  aria-live="polite"
                  className="px-0.5 text-xs leading-[18px] text-status-error-fg"
                >
                  Enter your email.
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <label
                htmlFor={passwordInputId}
                className="block text-[13px] font-bold leading-[18px] text-text-primary"
              >
                Password
              </label>
              <div
                className={`flex min-h-[52px] items-center rounded-[13px] border bg-surface-raised pl-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
                  passwordMissing ? "border-status-error-fg" : "border-border"
                }`}
              >
                <input
                  ref={passwordInputRef}
                  id={passwordInputId}
                  aria-label="Password"
                  aria-invalid={passwordMissing}
                  aria-describedby={
                    passwordMissing ? passwordErrorId : undefined
                  }
                  autoComplete="current-password"
                  type={passwordVisible ? "text" : "password"}
                  value={state.password}
                  onChange={(event) =>
                    actions.changePassword(event.target.value)
                  }
                  placeholder="Enter your password"
                  className="h-[50px] min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-disabled"
                />
                <button
                  type="button"
                  aria-label={
                    passwordVisible ? "Hide password" : "Show password"
                  }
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
                  Enter your password.
                </p>
              ) : null}
            </div>
          </div>

          {state.error ? (
            <ErrorNotice>
              <p>{state.error}</p>
              {state.reviewOptionsForError ? (
                <button
                  type="button"
                  onClick={actions.openAdvanced}
                  className="mt-1 min-h-8 text-left text-xs font-bold text-text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
                >
                  Review sign-in options
                </button>
              ) : null}
            </ErrorNotice>
          ) : null}

          <button
            type="submit"
            aria-busy={state.loading}
            disabled={state.loading}
            className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-[15px] bg-action-primary-bg px-[18px] py-3.5 text-sm font-bold text-text-inverse hover:bg-action-primary-bg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas disabled:cursor-not-allowed disabled:opacity-60"
          >
            {state.loading ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="h-[18px] w-[18px] animate-spin"
                />
                Signing in…
              </>
            ) : (
              "Sign in"
            )}
          </button>
        </form>

        <div className="flex flex-col items-center gap-0.5">
          {state.registrationAllowed ? (
            <button
              type="button"
              onClick={actions.openRegistration}
              className="min-h-12 rounded-lg px-3 text-[13px] text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            >
              {isAddAccountMode ? "Need a new account? " : "New here? "}
              <span className="font-bold text-text-primary">
                Create account
              </span>
            </button>
          ) : null}

          <button
            type="button"
            aria-label={
              configuredServerHost
                ? `Open sign-in options. Self-hosted server ${configuredServerHost}.`
                : "Open sign-in options. LumoraLingo service."
            }
            onClick={actions.openAdvanced}
            className="flex min-h-12 max-w-full items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-bold text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
          >
            <Settings2 aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>Sign-in options</span>
            {configuredServerHost ? (
              <span className="ml-0.5 flex min-w-0 items-center gap-1.5 font-normal">
                <span
                  aria-hidden="true"
                  className="h-[5px] w-[5px] shrink-0 rounded-full bg-status-info-fg"
                />
                <span className="truncate">{configuredServerHost}</span>
              </span>
            ) : null}
          </button>
        </div>
      </section>

      <AdvancedSignInDialog actions={actions} state={state} />
    </>
  );
}
