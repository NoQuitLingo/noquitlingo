import {
  useState,
  useEffect,
  useEffectEvent,
  useRef,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { Loader2 } from "lucide-react";
import {
  authService,
  AuthRuntimeChangedError,
  getSocialSignInOptions,
  SIGNUP_TERMS_VERSION,
  type RegistrationStatus,
  type SocialProvider,
} from "@noquitlingo/api";
import { signupInviteErrorKey, useRetryCountdown } from "@noquitlingo/shared";
import { useNavigate, useLocation, Link } from "react-router-dom";
import {
  message,
  type MessageDescriptor,
  type MessageKey,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  AuthPageFrame,
  AuthPanel,
} from "../../components/layout/AuthPageFrame";
import {
  authInputBaseClass,
  authSubmitBaseClass,
  authSubmitClass,
  authTextActionClass,
} from "../../components/layout/authFormStyles";
import { useToast } from "../../components/ui/Toast";
import {
  register,
  checkRegistrationStatus,
  activateAccountById,
  getAuthSessionScope,
  initializeAuthBaseUrlFromStorage,
  subscribeAuthSessionScope,
} from "../../api/auth";
import {
  buildAddAccountLoginPath,
  getLoginReturnPath,
  isAddAccountLoginMode,
} from "./loginRouteMode";
import { resolveSignupBackendOrigin } from "./signInServer";
import {
  beginLoginAccountAttempt,
  rollbackLoginAccountAttempt,
  type LoginAccountAttempt,
} from "./loginAccountPersistence";
import { useAuth } from "../../context/AuthContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";
import { BackChevronIcon } from "../../components/ui/DirectionalIcons";
import { AuthEntryFrame } from "./AuthEntry";
import { browserInviteProviders } from "./browserProviderSignIn";
import { InvitedSignupMethods } from "./InvitedSignupMethods";
import { SignupInvitationEntry } from "./SignupInvitationEntry";
import { RegistrationClosedPanel } from "./RegistrationClosedPanel";
import { RegistrationChallenge } from "./RegistrationChallenge";
import { SignupLegalNotice } from "./SignupLegalNotice";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

interface AuthContextValue {
  login: (email: string, password: string) => Promise<void>;
}

type SignupSubmission = {
  controller: AbortController;
  handoffOrigin?: string;
};

const fields = [
  {
    name: "email",
    labelKey: "auth:register.emailLabel",
    type: "email",
    autoComplete: "email",
  },
  {
    name: "username",
    labelKey: "auth:register.usernameLabel",
    type: "text",
    autoComplete: "nickname",
  },
  {
    name: "password",
    labelKey: "auth:register.passwordLabel",
    type: "password",
    autoComplete: "new-password",
  },
  {
    name: "confirmPassword",
    labelKey: "auth:register.confirmPasswordLabel",
    type: "password",
    autoComplete: "new-password",
  },
] as const;
type FieldName = (typeof fields)[number]["name"];

export default function RegisterPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const isAddAccount = isAddAccountLoginMode(location.search);
  const returnTo = getLoginReturnPath(location.state?.returnTo);
  const loginPath = isAddAccount ? buildAddAccountLoginPath() : "/login";
  const loginState = { returnTo };
  const backToLogin = () =>
    navigate(loginPath, { replace: true, state: loginState });
  const localOnly =
    useOptionalDesktopRuntime()?.desktopRuntimeMode === "local-only";
  const origin = localOnly ? null : resolveSignupBackendOrigin();
  const { t, formatMessage } = useI18n();
  const { login } = useAuth() as AuthContextValue;
  const { addToast } = useToast();
  const [formData, setFormData] = useState({
    email: "",
    password: "",
    confirmPassword: "",
    username: "",
  });
  const [invitation, setInvitation] = useState<{
    code: string;
    current: () => boolean;
  } | null>(null);
  const [rejected, setRejected] = useState(false);
  const [inviteProviders, setInviteProviders] = useState<
    SocialProvider[] | null
  >(null);
  const [fieldError, setFieldError] = useState<{
    field: FieldName;
    messageKey: MessageKey;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [statusError, setStatusError] = useState<MessageDescriptor | null>(
    null,
  );
  const [statusReloadVersion, setStatusReloadVersion] = useState(0);
  const sessionScope = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthSessionScope,
  );
  const [availability, setAvailability] = useState<{
    origin: string;
    status: RegistrationStatus;
  } | null>(null);
  const settings = availability?.origin === origin ? availability.status : null;
  const inviteSignup = settings?.invite_signup_available === true;
  const emailSignup = settings?.registration_allowed === true || inviteSignup;
  const providerSignup = Boolean(inviteProviders?.length);
  const chooseEmail = emailSignup && location.state?.signupEmail === true;
  const retry = useRetryCountdown(
    origin ?? "",
    settings?.retry_after_seconds ?? 0,
  );
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const statusIsCurrent = useRef<() => boolean>(() => false);
  const submission = useRef<SignupSubmission | null>(null);

  useEffect(() => {
    // Only the email step goes in browser history. Never transfer the code
    // between sign-in servers, accounts or Add Account and ordinary signup.
    setInvitation(null);
    setRejected(false);
  }, [origin, isAddAccount, sessionScope]);

  useEffect(() => {
    setLoading(false);
    setTurnstileToken(null);
    setFieldError(null);
    setFormData((draft) => ({ ...draft, password: "", confirmPassword: "" }));
    return () => {
      submission.current?.controller.abort();
      submission.current = null;
    };
  }, [location.key, origin]);

  const reportStatusFailure = useEffectEvent((failure: unknown) => {
    const feedback = resolveWebActionFailure(
      failure,
      {
        title: t("auth:register.errors.statusTitle"),
        message: t("auth:register.errors.statusMessage"),
        titleDescriptor: message("auth:register.errors.statusTitle"),
        messageDescriptor: message("auth:register.errors.statusMessage"),
      },
      { operation: "auth.registration_status.load" },
    );
    setAvailability(null);
    setStatusError(feedback.messageDescriptor);
  });

  useEffect(() => {
    // The submit's own account binding must not reload the outgoing form.
    if (origin && submission.current?.handoffOrigin === origin) return;
    if (!submission.current) setLoading(false);
    setAvailability(null);
    setInviteProviders(null);
    setTurnstileToken(null);
    setStatusError(null);
    if (!origin) {
      setCheckingStatus(false);
      setStatusError(message("auth:register.errors.statusMessage"));
      return;
    }
    setCheckingStatus(true);
    const controller = new AbortController();
    const { signal } = controller;
    const isCurrent = authService.captureRuntimeGuard();
    statusIsCurrent.current = () => !signal.aborted && isCurrent();

    void checkRegistrationStatus({ origin, signal })
      .then((status) => {
        if (signal.aborted) return;
        setAvailability({ origin, status });
        // Email eligibility includes Turnstile and mail readiness. Provider
        // enrollment is a separate policy, only on the website's own origin.
        if (
          status.registration_allowed ||
          isDesktopRuntime() ||
          origin !== getRuntimeOrigin()
        ) {
          setInviteProviders([]);
          return;
        }
        void getSocialSignInOptions(origin, "web", signal)
          .then((options) => {
            if (!signal.aborted)
              setInviteProviders(browserInviteProviders(options));
          })
          .catch((failure) => {
            if (signal.aborted) return;
            // Keep invited email signup usable if it is independently available.
            if (status.invite_signup_available) setInviteProviders([]);
            else reportStatusFailure(failure);
          });
      })
      .catch((failure) => {
        if (!signal.aborted) reportStatusFailure(failure);
      })
      .finally(() => {
        if (!signal.aborted) setCheckingStatus(false);
      });

    return () => controller.abort();
  }, [origin, sessionScope, statusReloadVersion]);

  const rejectInvitation = () => {
    setInvitation(null);
    setRejected(true);
  };

  const handleChange = (field: FieldName, value: string) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    if (
      fieldError?.field === field ||
      (field === "password" && fieldError?.field === "confirmPassword")
    ) {
      setFieldError(null);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submission.current || retry.retrySeconds > 0) return;
    const isStatusCurrent = statusIsCurrent.current;
    if (
      !origin ||
      !settings ||
      checkingStatus ||
      statusError ||
      !isStatusCurrent()
    ) {
      setStatusReloadVersion((value) => value + 1);
      return;
    }
    if (!emailSignup || (inviteSignup && !invitation)) return;
    if (
      resolveSignupBackendOrigin() !== origin ||
      (invitation && !invitation.current())
    ) {
      backToLogin();
      return;
    }
    if (settings.turnstile_required && !turnstileToken) {
      addToast(t("auth:register.botCheck.required"), "warning");
      return;
    }

    const form = e.currentTarget;
    const invalidateField = (field: FieldName, messageKey: MessageKey) => {
      setFieldError({ field, messageKey });
      const control = form.elements.namedItem(field);
      if (control instanceof HTMLInputElement) control.focus();
    };
    if (formData.username && !/^[A-Za-z0-9_-]{3,50}$/.test(formData.username)) {
      invalidateField("username", "auth:register.errors.invalidUsername");
      return;
    }
    if (formData.password.length < 8) {
      invalidateField("password", "auth:register.errors.passwordTooShort");
      return;
    }
    if (!/[A-Za-z]/.test(formData.password) || !/\d/.test(formData.password)) {
      invalidateField("password", "auth:register.errors.passwordComposition");
      return;
    }
    if (formData.password !== formData.confirmPassword) {
      invalidateField(
        "confirmPassword",
        "auth:register.errors.passwordMismatch",
      );
      return;
    }

    const controller = new AbortController();
    const attempt: SignupSubmission = { controller };
    submission.current = attempt;
    const { signal } = controller;
    setFieldError(null);
    setLoading(true);
    setTurnstileToken(null); // Security proofs are single-use.
    const email = formData.email.trim();
    let loginAttempt: LoginAccountAttempt | null = null;
    let leavingSignup = false;

    try {
      // A rejection must not switch or interrupt the existing saved account.
      await register(
        {
          email,
          password: formData.password,
          username: formData.username || null,
          turnstile_token: turnstileToken,
          terms_version: SIGNUP_TERMS_VERSION,
          ...(inviteSignup && invitation
            ? { invitation_code: invitation.code }
            : {}),
        },
        origin,
      );
      if (signal.aborted || !isStatusCurrent()) return;
      attempt.handoffOrigin = origin;
      setInvitation(null);
      loginAttempt = beginLoginAccountAttempt({
        email,
        backendBaseUrl: origin,
      });
      activateAccountById(loginAttempt.accountId);
      await login(email, formData.password);
      if (signal.aborted) return;
      navigate(returnTo, { replace: true });
      leavingSignup = true;
    } catch (err: unknown) {
      if (loginAttempt) {
        rollbackLoginAccountAttempt(loginAttempt);
        initializeAuthBaseUrlFromStorage();
      }
      if (
        signal.aborted ||
        err instanceof AuthRuntimeChangedError ||
        (!loginAttempt && !isStatusCurrent())
      )
        return;
      if (attempt.handoffOrigin) {
        // Registration already committed. A failed automatic login cannot
        // retry creation or ask for the spent invitation a second time.
        addToast(t("auth:register.signInAfterCreation"), "warning");
        navigate(loginPath, {
          replace: true,
          state: { ...loginState, emailSignIn: true, fromSignup: true },
        });
        leavingSignup = true;
        return;
      }
      if (inviteSignup && signupInviteErrorKey(err)) {
        rejectInvitation();
        return;
      }
      retry.fail(err);
      const feedback = resolveWebActionFailure(
        err,
        {
          title: t("auth:register.errors.accountTitle"),
          message: t("auth:register.errors.accountMessage"),
          titleDescriptor: message("auth:register.errors.accountTitle"),
          messageDescriptor: message("auth:register.errors.accountMessage"),
        },
        { operation: "auth.register" },
      );
      addToast(feedback.message, "error");
    } finally {
      if (!signal.aborted && !leavingSignup) {
        submission.current = null;
        setTurnstileToken(null);
        setChallengeAttempt((value) => value + 1);
        if (!statusIsCurrent.current())
          setStatusReloadVersion((value) => value + 1);
        setLoading(false);
      }
    }
  };

  if (
    localOnly ||
    (settings && inviteProviders && !emailSignup && !providerSignup)
  ) {
    return (
      <AuthPageFrame>
        <RegistrationClosedPanel onBackToLogin={backToLogin} />
      </AuthPageFrame>
    );
  }

  if (
    checkingStatus ||
    (settings && !inviteProviders && (!inviteSignup || invitation))
  ) {
    return (
      <AuthPageFrame>
        <div role="status" className="flex items-center justify-center gap-3">
          <Loader2
            aria-hidden="true"
            className="h-5 w-5 motion-safe:animate-spin"
          />
          {t("common:status.loading")}
        </div>
      </AuthPageFrame>
    );
  }

  if (statusError) {
    return (
      <AuthPageFrame>
        <AuthPanel
          aria-labelledby="registration-status-title"
          className="space-y-5"
        >
          <h1
            id="registration-status-title"
            className="text-2xl font-bold leading-tight"
          >
            {t("auth:register.errors.statusTitle")}
          </h1>
          <p
            role="alert"
            className="text-base leading-relaxed text-text-secondary"
          >
            {formatMessage(statusError)}
          </p>
          <div className="grid justify-items-center gap-2">
            <button
              type="button"
              onClick={() => setStatusReloadVersion((version) => version + 1)}
              className={authSubmitClass}
            >
              {t("auth:register.actions.retry")}
            </button>
            <Link
              to={loginPath}
              state={loginState}
              className={authTextActionClass}
            >
              {t("auth:register.actions.backToSignIn")}
            </Link>
          </div>
        </AuthPanel>
      </AuthPageFrame>
    );
  }

  if (origin && (inviteSignup || providerSignup) && !loading) {
    if (!invitation) {
      return (
        <SignupInvitationEntry
          key={JSON.stringify([origin, isAddAccount, sessionScope])}
          origin={origin}
          rejected={rejected}
          onCancel={backToLogin}
          onSubmit={(code) => {
            if (!statusIsCurrent.current()) {
              setStatusReloadVersion((value) => value + 1);
              return;
            }
            setRejected(false);
            setInvitation({ code, current: authService.captureRuntimeGuard() });
          }}
        />
      );
    }
    if (inviteProviders?.length && !chooseEmail) {
      return (
        <InvitedSignupMethods
          origin={origin}
          providers={inviteProviders}
          invitation={invitation}
          returnTo={returnTo}
          addAccount={isAddAccount}
          onSignIn={backToLogin}
          onRejected={rejectInvitation}
          onEmail={
            emailSignup
              ? () =>
                  navigate(
                    { pathname: location.pathname, search: location.search },
                    { state: { ...loginState, signupEmail: true } },
                  )
              : undefined
          }
        />
      );
    }
  }

  const placeholders: Record<FieldName, string> = {
    email: t("auth:login.email.placeholder"),
    username: "reader_123",
    password: t("auth:register.passwordPlaceholder"),
    confirmPassword: t("auth:register.confirmPasswordPlaceholder"),
  };

  return (
    <AuthEntryFrame>
      <section aria-labelledby="registration-title" className="space-y-5">
        {providerSignup && chooseEmail ? (
          <button
            type="button"
            disabled={loading}
            onClick={() => navigate(-1)}
            className="-ms-2 inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-sm text-text-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-action-primary-bg"
          >
            <BackChevronIcon aria-hidden="true" className="size-5" />
            {t("common:actions.back")}
          </button>
        ) : null}
        <h1
          id="registration-title"
          className="break-words font-serif text-[26px] font-normal leading-8 text-text-primary [&:lang(zh)]:font-sans"
        >
          {t("auth:register.title")}
        </h1>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {fields.map(({ name, labelKey, type, autoComplete }) => {
            const invalid = fieldError?.field === name;
            const isPassword = name === "password";
            const hintId = `${name}-hint`;
            const errorId = `${name}-error`;
            const descriptionIds = [
              invalid ? errorId : "",
              isPassword ? hintId : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <div key={name} className="space-y-1">
                <label
                  htmlFor={name}
                  className="block text-[11px] uppercase leading-[14px] tracking-wider text-text-secondary"
                >
                  {t(labelKey)}
                </label>
                <input
                  id={name}
                  name={name}
                  type={type}
                  autoComplete={autoComplete}
                  autoCapitalize="none"
                  spellCheck={false}
                  value={formData[name]}
                  onChange={(event) => handleChange(name, event.target.value)}
                  required={name !== "username"}
                  aria-invalid={invalid || undefined}
                  aria-describedby={descriptionIds || undefined}
                  className={`${authInputBaseClass} min-h-12 rounded-lg border-border-default bg-surface-card px-3.5 font-mono placeholder:text-sm`}
                  placeholder={placeholders[name]}
                />
                {isPassword ? (
                  <p
                    id={hintId}
                    className="pt-0.5 text-[12.25px] leading-[17.5px] text-text-secondary"
                  >
                    {t("auth:register.passwordHint")}
                  </p>
                ) : null}
                {invalid ? (
                  <p
                    id={errorId}
                    role="alert"
                    className="text-sm leading-6 text-status-error-fg"
                  >
                    {t(fieldError.messageKey)}
                  </p>
                ) : null}
              </div>
            );
          })}

          {origin && settings?.turnstile_required ? (
            <RegistrationChallenge
              key={origin}
              origin={origin}
              settings={settings}
              attempt={challengeAttempt}
              pauseSeconds={retry.retrySeconds}
              onToken={setTurnstileToken}
            />
          ) : null}

          {!settings?.turnstile_required && retry.retrySeconds > 0 ? (
            <p className="text-sm leading-6 text-text-secondary">
              {t("auth:verification.wait", { seconds: retry.retrySeconds })}
            </p>
          ) : null}
          <button
            type="submit"
            aria-busy={loading}
            disabled={
              loading ||
              retry.retrySeconds > 0 ||
              !emailSignup ||
              (inviteSignup && !invitation) ||
              (settings?.turnstile_required && !turnstileToken)
            }
            className={`${authSubmitBaseClass} min-h-11 rounded-lg text-sm font-bold uppercase tracking-wider disabled:bg-action-secondary-bg disabled:text-text-secondary`}
          >
            {loading ? (
              <Loader2
                aria-hidden="true"
                className="h-5 w-5 shrink-0 motion-safe:animate-spin"
              />
            ) : null}
            {t(
              loading
                ? "auth:register.actions.creating"
                : "auth:register.actions.create",
            )}
          </button>
          <SignupLegalNotice />
        </form>

        <footer className="text-center text-sm text-text-secondary">
          {t("auth:register.existingAccount")}{" "}
          <Link
            to={loginPath}
            state={loginState}
            className="inline-flex min-h-11 items-center rounded-md text-text-primary hover:underline focus-visible:outline-brand"
          >
            {t("auth:register.actions.signIn")}
          </Link>
        </footer>
      </section>
    </AuthEntryFrame>
  );
}
