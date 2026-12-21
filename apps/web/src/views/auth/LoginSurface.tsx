import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, Eye, EyeOff, Loader2, Settings2, X } from "lucide-react";
import {
  getServerHostLabel,
  validateBackendOriginInput,
} from "@lumoralingo/shared";
import { useI18n } from "@lumoralingo/i18n/react";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useModalFocus } from "../../hooks/useModalFocus";
import {
  BackChevronIcon,
  ForwardArrowIcon,
} from "../../components/ui/DirectionalIcons";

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
  extensionAuthorization?: boolean;
  backendBaseUrl: string;
  backendOverrideEnabled: boolean;
  connectionError: string | null;
  providerOnlyRecovery?: boolean;
  desktopRecovery?: boolean;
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
  providerButtons?: ReactNode;
  providerPending?: boolean;
};

type ServerOptionProps = {
  description: string;
  label: string;
  onSelect: () => void;
  selected: boolean;
};

function ErrorNotice({
  children,
  compact = false,
}: {
  children: React.ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      role="alert"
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
      className="flex min-h-[66px] w-full items-center gap-3.5 border-b border-border-subtle px-4 py-3 text-start last:border-b-0 hover:bg-surface-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg"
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

function AdvancedSignInDialog({ actions, state }: LoginSurfaceProps) {
  const { t } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const [draftBackendBaseUrl, setDraftBackendBaseUrl] = useState(
    state.backendBaseUrl,
  );
  const [draftBackendOverrideEnabled, setDraftBackendOverrideEnabled] =
    useState(state.backendOverrideEnabled);
  const [serverUrlTouched, setServerUrlTouched] = useState(false);
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: state.advancedOpen,
    onClose: actions.closeAdvanced,
  });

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
      ? t(
          backendOriginResult.reason === "empty"
            ? "auth:login.errors.serverAddressMissing"
            : "auth:login.errors.serverAddressInvalid",
        )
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
              {t("auth:login.options.title")}
            </h2>
            <p id={descriptionId} className="sr-only">
              {t(
                state.extensionAuthorization
                  ? "auth:login.options.accountsDescription"
                  : "auth:login.options.description",
              )}
            </p>
          </div>
          <button
            type="button"
            aria-label={t("auth:login.options.close")}
            onClick={actions.closeAdvanced}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-subtle text-text-secondary hover:bg-action-secondary-bgHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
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
                  {t("auth:login.options.accountsTitle")}
                </h3>
                <p className="text-xs leading-[18px] text-text-secondary">
                  {t("auth:login.options.accountsDescription")}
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
                    const accountHost = getServerHostLabel(
                      account.backendBaseUrl,
                      t("auth:login.options.savedServer"),
                    );
                    const accountAction = isSwitching
                      ? t("auth:login.options.switchingTo")
                      : isActive
                        ? t("auth:login.options.continue")
                        : t("auth:login.options.use");
                    const accountStatus = isSwitching
                      ? t("auth:login.options.switching")
                      : isActive
                        ? t("auth:login.options.currentAccount")
                        : t("auth:login.options.savedAccount");

                    return (
                      <button
                        type="button"
                        key={account.id}
                        aria-label={t(
                          "auth:login.options.savedAccountAccessibility",
                          {
                            action: accountAction,
                            email: account.email,
                            server: accountHost,
                            status: accountStatus,
                          },
                        )}
                        aria-busy={isSwitching}
                        disabled={isDisabled}
                        onClick={() => actions.useSavedAccount(account.id)}
                        className="flex min-h-[74px] w-full items-center gap-3 border-b border-border-subtle px-4 py-3 text-start last:border-b-0 hover:bg-surface-subtle focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-action-primary-bg disabled:cursor-not-allowed disabled:opacity-55"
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
                                {t("auth:login.options.current")}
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
                          <ForwardArrowIcon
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

          {!state.extensionAuthorization && (
            <section
              className="space-y-3"
              aria-labelledby={`${titleId}-server`}
            >
              <div className="space-y-1 px-0.5">
                <h3
                  id={`${titleId}-server`}
                  className="text-[15px] font-bold leading-5 text-text-primary"
                >
                  {t("auth:login.options.serverTitle")}
                </h3>
              </div>

              <div
                role="radiogroup"
                aria-label={t("auth:login.options.serverGroupLabel")}
                className="overflow-hidden rounded-[17px] border border-border bg-surface-card"
              >
                <ServerOption
                  description={t("auth:login.options.lumoraServiceDescription")}
                  label={t("auth:login.options.lumoraService")}
                  onSelect={() => {
                    setDraftBackendOverrideEnabled(false);
                    setServerUrlTouched(false);
                  }}
                  selected={!draftBackendOverrideEnabled}
                />
                <ServerOption
                  description={t("auth:login.options.selfHostedDescription")}
                  label={t("auth:login.options.selfHosted")}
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
                    {t("auth:login.options.serverAddress")}
                  </label>
                  <div
                    className={`flex min-h-[52px] items-center rounded-[13px] border bg-surface-raised px-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
                      draftError ? "border-status-error-fg" : "border-border"
                    }`}
                  >
                    <input
                      id={`${titleId}-server-url`}
                      aria-label={t("auth:login.options.serverAddress")}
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
                      placeholder={t("auth:login.options.serverPlaceholder")}
                      className="h-[50px] min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-disabled"
                    />
                  </div>
                  <p className="px-0.5 text-xs leading-[18px] text-text-muted">
                    {t("auth:login.options.serverHelp")}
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
                {t("auth:login.options.saveServer")}
              </button>
            </section>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function LoginSurface({
  actions,
  state: saved,
  providerButtons,
  providerPending,
}: LoginSurfaceProps) {
  const { t } = useI18n();
  const runtime = useOptionalDesktopRuntime();
  // Desktop pins Cloud as an explicit URL. Change only the displayed choice,
  // never the saved destination, recovery target or a previous build's pin.
  const pinnedCloud =
    !saved.desktopRecovery &&
    saved.backendOverrideEnabled &&
    runtime?.isDesktop &&
    runtime.desktopRuntimeMode === "cloud" &&
    runtime.cloudChoiceAvailable &&
    runtime.officialCloudApiOrigin === saved.backendBaseUrl;
  const state = pinnedCloud
    ? { ...saved, backendOverrideEnabled: false }
    : saved;
  const emailInputId = useId();
  const passwordInputId = useId();
  const emailErrorId = `${emailInputId}-error`;
  const passwordErrorId = `${passwordInputId}-error`;
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const isAddAccountMode = state.mode === "add-account";
  const compact = state.extensionAuthorization;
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
      ? getServerHostLabel(
          state.backendBaseUrl,
          t("auth:login.options.customServer"),
        )
      : null;

  return (
    <>
      <section
        className={`relative flex w-full max-w-[400px] flex-col ${compact ? "gap-3" : "gap-7"}`}
      >
        {isAddAccountMode || state.desktopRecovery ? (
          <div
            className={compact ? "absolute start-0 top-0" : "-mb-2 min-h-12"}
          >
            <button
              type="button"
              aria-label={t(
                state.desktopRecovery
                  ? "common:actions.back"
                  : state.extensionAuthorization
                    ? "auth:extension.back"
                    : "auth:login.actions.backToAccounts",
              )}
              disabled={state.loading}
              onClick={actions.openAccountManager}
              className="-ms-2.5 flex h-12 w-12 items-center justify-center rounded-full text-text-secondary hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            >
              <BackChevronIcon className="h-[23px] w-[23px]" />
            </button>
          </div>
        ) : null}

        <header className={`space-y-1.5 text-center ${compact ? "px-10" : ""}`}>
          <h1
            className={`font-serif font-bold tracking-[-0.5px] text-text-primary ${compact ? "text-2xl leading-8" : "text-[28px] leading-[37px]"}`}
          >
            {t(
              state.extensionAuthorization && isAddAccountMode
                ? "auth:extension.signInTitle"
                : state.mode === "reauthenticate"
                  ? "auth:session.signInAgain"
                  : isAddAccountMode
                    ? "auth:login.title.addAccount"
                    : "auth:login.title.signIn",
            )}
          </h1>
          {state.desktopRecovery && configuredServerHost ? (
            <p className="text-[13px] text-text-secondary">
              {configuredServerHost}
            </p>
          ) : null}
          {state.extensionAuthorization || state.mode === "reauthenticate" ? (
            <p className="mx-auto max-w-xs text-[13px] leading-5 text-text-secondary">
              {t(
                state.desktopRecovery
                  ? "auth:session.localAccessKept"
                  : state.extensionAuthorization
                    ? "auth:extension.signInHint"
                    : "auth:login.subtitle.returning",
              )}
            </p>
          ) : null}
        </header>

        {providerButtons}
        <form
          hidden={state.providerOnlyRecovery}
          noValidate
          onSubmit={handleSubmit}
          className={compact ? "space-y-3" : "space-y-5"}
        >
          <div className={compact ? "space-y-3" : "space-y-4"}>
            <div className="space-y-2">
              <label
                htmlFor={emailInputId}
                className="block text-[13px] font-bold leading-[18px] text-text-primary"
              >
                {t("auth:login.email.label")}
              </label>
              <div
                className={`flex ${compact ? "min-h-12" : "min-h-[52px]"} items-center rounded-[13px] border bg-surface-raised px-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
                  emailMissing ? "border-status-error-fg" : "border-border"
                }`}
              >
                <input
                  ref={emailInputRef}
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
                  className={`${compact ? "h-11" : "h-[50px]"} min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-disabled`}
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
                className="block text-[13px] font-bold leading-[18px] text-text-primary"
              >
                {t("auth:login.password.label")}
              </label>
              <div
                className={`flex ${compact ? "min-h-12" : "min-h-[52px]"} items-center rounded-[13px] border bg-surface-raised ps-[15px] transition-colors focus-within:border-action-primary-bg focus-within:ring-1 focus-within:ring-action-primary-bg/25 ${
                  passwordMissing ? "border-status-error-fg" : "border-border"
                }`}
              >
                <input
                  ref={passwordInputRef}
                  id={passwordInputId}
                  aria-label={t("auth:login.password.label")}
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
                  placeholder={t("auth:login.password.placeholder")}
                  className={`${compact ? "h-11" : "h-[50px]"} min-w-0 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-disabled`}
                />
                <button
                  type="button"
                  aria-label={t(
                    passwordVisible
                      ? "auth:login.password.hide"
                      : "auth:login.password.show",
                  )}
                  onClick={() => setPasswordVisible((visible) => !visible)}
                  className={`flex ${compact ? "h-11 w-11" : "h-12 w-12"} shrink-0 items-center justify-center rounded-full text-text-muted hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg`}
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
            <ErrorNotice>
              <p>{state.error}</p>
              {state.reviewOptionsForError &&
              (!state.extensionAuthorization ||
                state.savedAccounts.length > 0) ? (
                <button
                  type="button"
                  onClick={actions.openAdvanced}
                  className="mt-1 min-h-8 text-start text-xs font-bold text-text-primary underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
                >
                  {t("auth:login.actions.reviewOptions")}
                </button>
              ) : null}
            </ErrorNotice>
          ) : null}

          <button
            type="submit"
            aria-busy={state.loading}
            disabled={state.loading}
            className={`flex ${compact ? "min-h-12 py-3" : "min-h-[52px] py-3.5"} w-full items-center justify-center gap-2 rounded-[15px] bg-action-primary-bg px-[18px] text-sm font-bold text-text-inverse hover:bg-action-primary-bg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg focus-visible:ring-offset-2 focus-visible:ring-offset-surface-canvas disabled:cursor-not-allowed disabled:opacity-60`}
          >
            {state.loading && !providerPending ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="h-[18px] w-[18px] animate-spin"
                />
                {t("auth:login.actions.signingIn")}
              </>
            ) : (
              t("auth:login.actions.signIn")
            )}
          </button>
        </form>

        <div className="flex flex-col items-center gap-0.5">
          {state.registrationAllowed ? (
            <button
              type="button"
              onClick={actions.openRegistration}
              className={`${compact ? "min-h-11" : "min-h-12"} rounded-lg px-3 text-[13px] text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg`}
            >
              {isAddAccountMode ? (
                <>{t("auth:login.newAccount.addAccount")} </>
              ) : null}
              <span className="font-bold text-text-primary">
                {t("auth:login.actions.createAccount")}
              </span>
            </button>
          ) : null}

          {!state.desktopRecovery &&
          (!state.extensionAuthorization || state.savedAccounts.length > 0) ? (
            <button
              type="button"
              aria-label={
                configuredServerHost
                  ? t("auth:login.options.openSelfHostedAccessibility", {
                      server: configuredServerHost,
                    })
                  : t("auth:login.options.openDefaultAccessibility")
              }
              onClick={actions.openAdvanced}
              className="flex min-h-12 max-w-full items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-bold text-text-muted hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
            >
              <Settings2 aria-hidden="true" className="h-4 w-4 shrink-0" />
              <span>{t("auth:login.actions.openOptions")}</span>
              {configuredServerHost ? (
                <span className="ms-0.5 flex min-w-0 items-center gap-1.5 font-normal">
                  <span
                    aria-hidden="true"
                    className="h-[5px] w-[5px] shrink-0 rounded-full bg-status-info-fg"
                  />
                  <span className="truncate">{configuredServerHost}</span>
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      </section>

      {!state.desktopRecovery && (
        <AdvancedSignInDialog actions={actions} state={state} />
      )}
    </>
  );
}
