import {
  useState,
  useEffect,
  useRef,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { Loader2 } from "lucide-react";
import {
  authService,
  AuthRuntimeChangedError,
  SIGNUP_TERMS_VERSION,
  type RegistrationStatus,
} from "@lumoralingo/api";
import { signupInviteErrorKey, useRetryCountdown } from "@lumoralingo/shared";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { message, type MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  AuthPageFrame,
  AuthPanel,
} from "../../components/layout/AuthPageFrame";
import {
  authHeadingClass,
  authInputClass,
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
import { startDesktopOnboarding } from "../../features/desktop-onboarding/useDesktopHomeOnboarding";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { RegistrationClosedPanel } from "./RegistrationClosedPanel";
import { RegistrationChallenge } from "./RegistrationChallenge";
import { SignupLegalNotice } from "./SignupLegalNotice";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import {
  extensionContinuation,
  extensionRegistrationStatus,
  extensionSignInPath,
  readExtensionTransaction,
} from "./extensionAuthorization";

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
const invitationField = {
  name: "invitationCode",
  labelKey: "auth:register.invitationLabel",
  type: "password",
  autoComplete: "off",
} as const;
type FieldName = (typeof fields)[number]["name"] | typeof invitationField.name;

export default function RegisterPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const continuation = extensionContinuation(location.search);
  const extensionHandle = continuation?.handle;
  const isAddAccount = isAddAccountLoginMode(location.search);
  const returnTo = getLoginReturnPath(location.state?.returnTo);
  const loginPath = extensionHandle
    ? extensionSignInPath(extensionHandle)
    : isAddAccount
      ? buildAddAccountLoginPath()
      : "/login";
  const loginState = extensionHandle ? undefined : { returnTo };
  const localOnly =
    useOptionalDesktopRuntime()?.desktopRuntimeMode === "local-only";
  const origin = localOnly
    ? null
    : continuation
      ? (continuation.transaction?.webOrigin ?? null)
      : resolveSignupBackendOrigin();
  const { t } = useI18n();
  const { login } = useAuth() as AuthContextValue;
  const { addToast } = useToast();
  const [formData, setFormData] = useState({
    email: "",
    password: "",
    confirmPassword: "",
    username: "",
    invitationCode: "",
  });
  const [fieldError, setFieldError] = useState<{
    field: FieldName;
    messageKey: MessageKey;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [statusError, setStatusError] = useState("");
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
  const inviteSignup =
    isDesktopRuntime() &&
    !continuation &&
    settings?.invite_signup_available === true;
  const registrationOpen =
    settings?.registration_allowed === true || inviteSignup;
  const retry = useRetryCountdown(
    origin ?? "",
    settings?.retry_after_seconds ?? 0,
  );
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const statusIsCurrent = useRef<() => boolean>(() => false);
  const submission = useRef<SignupSubmission | null>(null);

  useEffect(() => {
    // The invitation is a bearer secret tied to this signup route and server.
    setFormData((draft) =>
      draft.invitationCode ? { ...draft, invitationCode: "" } : draft,
    );
    setFieldError((error) =>
      error?.field === "invitationCode" ? null : error,
    );
    return () => {
      submission.current?.controller.abort();
      submission.current = null;
    };
  }, [location.key, origin]);

  useEffect(() => {
    // The submit's own account binding must not reload the outgoing form.
    if (origin && submission.current?.handoffOrigin === origin) return;
    if (!submission.current) setLoading(false);
    setAvailability(null);
    setTurnstileToken(null);
    setStatusError("");
    if (!origin) {
      setCheckingStatus(false);
      setStatusError(t("auth:register.errors.statusMessage"));
      return;
    }
    setCheckingStatus(true);
    const controller = new AbortController();
    const { signal } = controller;
    const isCurrent = authService.captureRuntimeGuard();
    statusIsCurrent.current = () => !signal.aborted && isCurrent();

    void (
      extensionHandle
        ? extensionRegistrationStatus()
        : checkRegistrationStatus({ origin, signal })
    )
      .then((status) => {
        if (!signal.aborted) setAvailability({ origin, status });
      })
      .catch((caughtError) => {
        if (signal.aborted) return;
        const feedback = resolveWebActionFailure(
          caughtError,
          {
            title: t("auth:register.errors.statusTitle"),
            message: t("auth:register.errors.statusMessage"),
            titleDescriptor: message("auth:register.errors.statusTitle"),
            messageDescriptor: message("auth:register.errors.statusMessage"),
          },
          { operation: "auth.registration_status.load" },
        );
        setStatusError(feedback.message);
      })
      .finally(() => {
        if (!signal.aborted) setCheckingStatus(false);
      });

    return () => controller.abort();
  }, [
    extensionHandle,
    location.key,
    origin,
    sessionScope,
    statusReloadVersion,
    t,
  ]);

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
    if (!registrationOpen) return;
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
    const invitationCode = formData.invitationCode.trim();
    if (inviteSignup && !invitationCode) {
      invalidateField(
        "invitationCode",
        "auth:register.errors.invitationRequired",
      );
      return;
    }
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
      if (extensionHandle && !readExtensionTransaction(extensionHandle)) {
        navigate(continuation!.path, { replace: true });
        leavingSignup = true;
        return;
      }
      // A rejection must not switch or interrupt the existing saved account.
      await register(
        {
          email,
          password: formData.password,
          username: formData.username || null,
          turnstile_token: turnstileToken,
          terms_version: SIGNUP_TERMS_VERSION,
          ...(inviteSignup ? { invitation_code: invitationCode } : {}),
        },
        origin,
      );
      if (signal.aborted || !isStatusCurrent()) return;
      if (inviteSignup)
        setFormData((draft) => ({ ...draft, invitationCode: "" }));
      attempt.handoffOrigin = origin;
      loginAttempt = beginLoginAccountAttempt({
        email,
        backendBaseUrl: origin,
      });
      activateAccountById(loginAttempt.accountId);
      await login(email, formData.password);
      if (signal.aborted) return;
      if (isDesktopRuntime() && !continuation) {
        // Cache admission is still closed if email verification is required.
        // Persist to the signed-in owner now; only protected Home reads it.
        startDesktopOnboarding(getAuthSessionScope());
      }
      navigate(continuation?.path ?? returnTo, { replace: true });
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
      const inviteError =
        inviteSignup && !loginAttempt ? signupInviteErrorKey(err) : undefined;
      if (inviteError) {
        setFormData((draft) => ({ ...draft, invitationCode: "" }));
        invalidateField("invitationCode", inviteError);
        return;
      }
      if (!loginAttempt) retry.fail(err);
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

  if (localOnly || (settings && !registrationOpen)) {
    return (
      <AuthPageFrame>
        <RegistrationClosedPanel
          onBackToLogin={() => navigate(loginPath, { state: loginState })}
        />
      </AuthPageFrame>
    );
  }

  if (checkingStatus) {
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
            {statusError}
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

  const placeholders: Record<FieldName, string> = {
    invitationCode: "",
    email: t("auth:login.email.placeholder"),
    username: "reader_123",
    password: t("auth:register.passwordPlaceholder"),
    confirmPassword: t("auth:register.confirmPasswordPlaceholder"),
  };

  return (
    <AuthPageFrame>
      <AuthPanel aria-labelledby="registration-title" className="space-y-6">
        <h1
          id="registration-title"
          className={`${authHeadingClass} text-center`}
        >
          {t("auth:register.title")}
        </h1>

        <form onSubmit={handleSubmit} className="space-y-4">
          {(inviteSignup ? [invitationField, ...fields] : fields).map(
            ({ name, labelKey, type, autoComplete }) => {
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
                <div key={name} className="space-y-1.5">
                  <label
                    htmlFor={name}
                    className="block text-base font-semibold"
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
                    maxLength={name === "invitationCode" ? 64 : undefined}
                    aria-invalid={invalid || undefined}
                    aria-describedby={descriptionIds || undefined}
                    className={authInputClass}
                    placeholder={placeholders[name]}
                  />
                  {isPassword ? (
                    <p
                      id={hintId}
                      className="text-sm leading-6 text-text-secondary"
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
            },
          )}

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
          <SignupLegalNotice />
          <button
            type="submit"
            aria-busy={loading}
            disabled={
              loading ||
              retry.retrySeconds > 0 ||
              !registrationOpen ||
              (inviteSignup && !formData.invitationCode.trim()) ||
              (settings?.turnstile_required && !turnstileToken)
            }
            className={authSubmitClass}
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
        </form>

        <footer className="border-t border-border-default pt-2 text-center text-base text-text-secondary">
          {t("auth:register.existingAccount")}{" "}
          <Link
            to={loginPath}
            state={loginState}
            className={authTextActionClass}
          >
            {t("auth:register.actions.signIn")}
          </Link>
        </footer>
      </AuthPanel>
    </AuthPageFrame>
  );
}
