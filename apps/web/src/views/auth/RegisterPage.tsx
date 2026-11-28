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
  SIGNUP_TERMS_VERSION,
  type RegistrationStatus,
} from "@lumoralingo/api";
import { useRetryCountdown } from "@lumoralingo/shared";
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
  getAuthBaseUrl,
  initializeAuthBaseUrlFromStorage,
  subscribeAuthSessionScope,
} from "../../api/auth";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";
import {
  beginLoginAccountAttempt,
  rollbackLoginAccountAttempt,
  type LoginAccountAttempt,
} from "./loginAccountPersistence";
import { useAuth } from "../../context/AuthContext";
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
  const { search } = useLocation();
  const continuation = extensionContinuation(search);
  const extensionHandle = continuation?.handle;
  const loginPath = extensionHandle
    ? extensionSignInPath(extensionHandle)
    : "/login";
  const { t } = useI18n();
  const { login } = useAuth() as AuthContextValue;
  const { addToast } = useToast();
  const [formData, setFormData] = useState({
    email: "",
    password: "",
    confirmPassword: "",
    username: "",
  });
  const [fieldError, setFieldError] = useState<{
    field: FieldName;
    messageKey: MessageKey;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [registrationClosed, setRegistrationClosed] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [statusError, setStatusError] = useState("");
  const [statusReloadVersion, setStatusReloadVersion] = useState(0);
  const backendBaseUrl = useSyncExternalStore(
    subscribeAuthSessionScope,
    getAuthBaseUrl,
  );
  const [settings, setSettings] = useState<RegistrationStatus | null>(null);
  const retry = useRetryCountdown(
    backendBaseUrl,
    settings?.retry_after_seconds ?? 0,
  );
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [challengeAttempt, setChallengeAttempt] = useState(0);
  const statusIsCurrent = useRef<() => boolean>(() => false);

  useEffect(() => {
    let cancelled = false;
    setCheckingStatus(true);
    setStatusError("");
    setTurnstileToken(null);
    const isCurrent = authService.captureRuntimeGuard();
    statusIsCurrent.current = isCurrent;

    void (
      extensionHandle
        ? extensionRegistrationStatus()
        : checkRegistrationStatus()
    )
      .then((status) => {
        if (!cancelled) {
          setSettings(status);
          setRegistrationClosed(!status.registration_allowed);
        }
      })
      .catch((caughtError) => {
        if (cancelled) return;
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
        if (!cancelled) setCheckingStatus(false);
      });

    return () => {
      cancelled = true;
    };
  }, [backendBaseUrl, extensionHandle, statusReloadVersion, t]);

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
    if (loading || retry.retrySeconds > 0) return;
    if (
      !settings ||
      checkingStatus ||
      statusError ||
      !statusIsCurrent.current()
    ) {
      setStatusReloadVersion((value) => value + 1);
      return;
    }
    if (!settings.registration_allowed) return;
    if (settings.turnstile_required && !turnstileToken) {
      addToast(t("auth:register.botCheck.required"), "warning");
      return;
    }

    const invalidateField = (field: FieldName, messageKey: MessageKey) => {
      setFieldError({ field, messageKey });
      const control = e.currentTarget.elements.namedItem(field);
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

    setFieldError(null);
    setLoading(true);
    let loginAttempt: LoginAccountAttempt | null = null;

    try {
      const transaction = extensionHandle
        ? readExtensionTransaction(extensionHandle)
        : null;
      if (extensionHandle && !transaction) {
        navigate(continuation!.path);
        return;
      }
      loginAttempt = beginLoginAccountAttempt({
        email: formData.email.trim(),
        backendBaseUrl:
          transaction?.webOrigin ?? (getAuthBaseUrl() || getRuntimeOrigin()),
      });
      activateAccountById(loginAttempt.accountId);
      await register({
        email: formData.email,
        password: formData.password,
        username: formData.username || null,
        turnstile_token: turnstileToken,
        terms_version: SIGNUP_TERMS_VERSION,
      });
      // Auto login after registration
      await login(formData.email, formData.password);
      navigate(continuation?.path ?? "/nav");
    } catch (err: unknown) {
      retry.fail(err);
      if (loginAttempt) {
        rollbackLoginAccountAttempt(loginAttempt);
        initializeAuthBaseUrlFromStorage();
      }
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
      setTurnstileToken(null);
      setChallengeAttempt((value) => value + 1);
      if (!statusIsCurrent.current())
        setStatusReloadVersion((value) => value + 1);
      setLoading(false);
    }
  };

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
            <Link to={loginPath} className={authTextActionClass}>
              {t("auth:register.actions.backToSignIn")}
            </Link>
          </div>
        </AuthPanel>
      </AuthPageFrame>
    );
  }

  if (registrationClosed) {
    return (
      <AuthPageFrame>
        <RegistrationClosedPanel onBackToLogin={() => navigate(loginPath)} />
      </AuthPageFrame>
    );
  }

  const placeholders: Record<FieldName, string> = {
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
              <div key={name} className="space-y-1.5">
                <label htmlFor={name} className="block text-base font-semibold">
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
          })}

          {settings?.turnstile_required ? (
            <RegistrationChallenge
              key={backendBaseUrl}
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
              !settings ||
              (settings.turnstile_required && !turnstileToken)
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
          <Link to={loginPath} className={authTextActionClass}>
            {t("auth:register.actions.signIn")}
          </Link>
        </footer>
      </AuthPanel>
    </AuthPageFrame>
  );
}
