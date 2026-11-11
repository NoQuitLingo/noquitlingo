/**
 * Register Page - Modern glassmorphism design with validation
 */
import {
  useState,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { authService, type RegistrationStatus } from "@lumoralingo/api";
import { useRetryCountdown } from "@lumoralingo/shared";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { message } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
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

interface RegisterFormData {
  email: string;
  password: string;
  confirmPassword: string;
  username: string;
}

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
  const [formData, setFormData] = useState<RegisterFormData>({
    email: "",
    password: "",
    confirmPassword: "",
    username: "",
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [passwordStrength, setPasswordStrength] = useState(0);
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

  const checkPasswordStrength = (password: string) => {
    let strength = 0;
    if (password.length >= 8) strength++;
    if (password.length >= 12) strength++;
    if (/[a-z]/.test(password) && /[A-Z]/.test(password)) strength++;
    if (/\d/.test(password)) strength++;
    if (/[^a-zA-Z0-9]/.test(password)) strength++;
    return Math.min(strength, 4);
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
    if (name === "password") {
      setPasswordStrength(checkPasswordStrength(value));
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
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
      setError(t("auth:register.botCheck.required"));
      return;
    }

    // Validation
    if (formData.password !== formData.confirmPassword) {
      setError(t("auth:register.errors.passwordMismatch"));
      return;
    }

    if (formData.password.length < 8) {
      setError(t("auth:register.errors.passwordTooShort"));
      return;
    }

    if (!/[A-Za-z]/.test(formData.password) || !/\d/.test(formData.password)) {
      setError(t("auth:register.errors.passwordComposition"));
      return;
    }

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
      await register(
        formData.email,
        formData.password,
        formData.username || null,
        turnstileToken,
      );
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
      setError(feedback.message);
    } finally {
      setTurnstileToken(null);
      setChallengeAttempt((value) => value + 1);
      if (!statusIsCurrent.current())
        setStatusReloadVersion((value) => value + 1);
      setLoading(false);
    }
  };

  const strengthColors = [
    "bg-status-error-fg",
    "bg-status-error-fg/80",
    "bg-status-warning-fg",
    "bg-status-success-fg",
    "bg-action-primary-bg",
  ];
  const strengthLabels = [
    t("auth:register.strength.veryWeak"),
    t("auth:register.strength.weak"),
    t("auth:register.strength.fair"),
    t("auth:register.strength.strong"),
    t("auth:register.strength.veryStrong"),
  ];

  // Show loading while checking registration status
  if (checkingStatus) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface-canvas">
        <div className="w-12 h-12 border-4 border-action-primary-bg/30 border-t-action-primary-bg rounded-full animate-spin" />
      </div>
    );
  }

  if (statusError) {
    return (
      <div className="relative flex min-h-screen items-center justify-center bg-surface-canvas p-4">
        <div role="alert" className="w-full max-w-md space-y-4 text-center">
          <h1 className="text-xl font-semibold text-text-primary">
            {t("auth:register.errors.statusTitle")}
          </h1>
          <p className="text-sm text-text-secondary">{statusError}</p>
          <div className="flex justify-center gap-3">
            <button
              type="button"
              onClick={() => setStatusReloadVersion((version) => version + 1)}
              className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
            >
              {t("auth:register.actions.retry")}
            </button>
            <button
              type="button"
              onClick={() => navigate(loginPath)}
              className="rounded-full border border-border-default px-4 py-2 text-sm font-semibold text-text-primary"
            >
              {t("auth:register.actions.backToSignIn")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Show closed message if registration is disabled
  if (registrationClosed) {
    return (
      <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-surface-canvas p-4 font-sans">
        <div className="absolute inset-0 overflow-hidden pointer-events-none">
          <div className="absolute top-1/3 right-1/4 w-[500px] h-[500px] bg-action-secondary-bg/10 rounded-full blur-[120px] animate-pulse" />
          <div className="absolute bottom-1/3 left-1/4 w-[400px] h-[400px] bg-action-primary-bg/10 rounded-full blur-[100px] animate-pulse delay-1000" />
          <div className="absolute inset-0 bg-[url('/noise.svg')] opacity-[0.03]" />
        </div>

        <div className="relative z-10 w-full max-w-md">
          <RegistrationClosedPanel onBackToLogin={() => navigate(loginPath)} />
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-surface-canvas p-4 font-sans">
      {/* Animated background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-1/3 right-1/4 w-[500px] h-[500px] bg-action-secondary-bg/10 rounded-full blur-[120px] animate-pulse" />
        <div className="absolute bottom-1/3 left-1/4 w-[400px] h-[400px] bg-action-primary-bg/10 rounded-full blur-[100px] animate-pulse delay-1000" />
        <div className="absolute inset-0 bg-[url('/noise.svg')] opacity-[0.03]" />
      </div>

      {/* Register Card */}
      <div className="relative w-full max-w-md z-10">
        <div className="backdrop-blur-2xl bg-surface-card/90 border border-border rounded-3xl shadow-2xl p-8 md:p-10 relative overflow-hidden">
          <div className="absolute inset-0 bg-gradient-to-br from-surface-card/40 to-transparent pointer-events-none" />

          <div className="relative z-10">
            {/* Header */}
            <div className="text-center mb-8">
              <h1 className="text-3xl font-serif font-bold text-text-primary mb-2 tracking-tight">
                {t("auth:register.heroTitle")}
              </h1>
              <p className="text-text-muted text-sm font-light">
                {t("auth:register.subtitle")}
              </p>
            </div>

            {/* Error Message */}
            {error && (
              <p
                role="alert"
                className="mb-6 rounded-xl border border-status-error-fg/20 bg-status-error-fg/10 p-4 text-sm text-status-error-fg"
              >
                {error}
              </p>
            )}

            {/* Register Form */}
            <form onSubmit={handleSubmit} className="space-y-5">
              <div>
                <label
                  htmlFor="email"
                  className="block text-[10px] font-bold font-mono text-text-muted uppercase mb-2 ms-1 tracking-widest"
                >
                  {t("auth:register.emailLabel")}
                </label>
                <input
                  id="email"
                  type="email"
                  name="email"
                  value={formData.email}
                  onChange={handleChange}
                  required
                  className="w-full px-4 py-3 bg-surface-card border border-border rounded-xl text-text-primary placeholder:text-text-muted focus:outline-none focus:border-action-primary-bg/50 transition-all hover:bg-surface-raisedHover"
                  placeholder={t("auth:login.email.placeholder")}
                />
              </div>

              <div>
                <label
                  htmlFor="username"
                  className="block text-[10px] font-bold font-mono text-text-muted uppercase mb-2 ms-1 tracking-widest"
                >
                  {t("auth:register.usernameLabel")}
                </label>
                <input
                  id="username"
                  type="text"
                  name="username"
                  value={formData.username}
                  onChange={handleChange}
                  className="w-full px-4 py-3 bg-surface-card border border-border rounded-xl text-text-primary placeholder:text-text-muted focus:outline-none focus:border-action-primary-bg/50 transition-all hover:bg-surface-raisedHover"
                  placeholder={t("auth:register.usernamePlaceholder")}
                />
              </div>

              <div>
                <label
                  htmlFor="password"
                  className="block text-[10px] font-bold font-mono text-text-muted uppercase mb-2 ms-1 tracking-widest"
                >
                  {t("auth:register.passwordLabel")}
                </label>
                <input
                  id="password"
                  type="password"
                  name="password"
                  value={formData.password}
                  onChange={handleChange}
                  required
                  className="w-full px-4 py-3 bg-surface-card border border-border rounded-xl text-text-primary placeholder:text-text-muted focus:outline-none focus:border-action-primary-bg/50 transition-all hover:bg-surface-raisedHover"
                  placeholder={t("auth:register.passwordPlaceholder")}
                />
                {/* Password strength indicator */}
                {formData.password && (
                  <div className="mt-3">
                    <div className="flex gap-1 h-1">
                      {[0, 1, 2, 3].map((i) => (
                        <div
                          key={i}
                          className={`flex-1 rounded-full transition-all duration-300 ${
                            i < passwordStrength
                              ? strengthColors[passwordStrength]
                              : "bg-border"
                          }`}
                        />
                      ))}
                    </div>
                    <p className="text-[10px] text-text-muted font-mono mt-2 text-end uppercase tracking-widest">
                      {strengthLabels[passwordStrength]}
                    </p>
                  </div>
                )}
              </div>

              <div>
                <label
                  htmlFor="confirmPassword"
                  className="block text-[10px] font-bold font-mono text-text-muted uppercase mb-2 ms-1 tracking-widest"
                >
                  {t("auth:register.confirmPasswordLabel")}
                </label>
                <input
                  id="confirmPassword"
                  type="password"
                  name="confirmPassword"
                  value={formData.confirmPassword}
                  onChange={handleChange}
                  required
                  className="w-full px-4 py-3 bg-surface-card border border-border rounded-xl text-text-primary placeholder:text-text-muted focus:outline-none focus:border-action-primary-bg/50 transition-all hover:bg-surface-raisedHover"
                  placeholder={t("auth:register.confirmPasswordPlaceholder")}
                />
              </div>

              {settings?.turnstile_required ? (
                <RegistrationChallenge
                  key={backendBaseUrl}
                  settings={settings}
                  attempt={challengeAttempt}
                  pauseSeconds={retry.retrySeconds}
                  onToken={setTurnstileToken}
                />
              ) : null}

              {retry.retrySeconds > 0 ? (
                <p className="text-sm text-text-muted">
                  {t("auth:verification.wait", { seconds: retry.retrySeconds })}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={
                  loading ||
                  retry.retrySeconds > 0 ||
                  !settings ||
                  (settings.turnstile_required && !turnstileToken)
                }
                className="w-full py-3.5 px-4 bg-action-primary-bg text-text-inverse font-bold uppercase text-sm tracking-widest rounded-xl hover:bg-action-primary-bg/90 focus:outline-none focus:ring-2 focus:ring-action-primary-bg/50 transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.2)] hover:shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.4)] hover:scale-[1.02] active:scale-[0.98]"
              >
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <svg
                      className="animate-spin h-4 w-4 text-text-inverse"
                      viewBox="0 0 24 24"
                    >
                      <circle
                        className="opacity-25"
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        fill="none"
                      />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                      />
                    </svg>
                    {t("auth:register.actions.creating")}
                  </span>
                ) : (
                  t("auth:register.actions.create")
                )}
              </button>
            </form>

            {/* Divider */}
            <div className="flex items-center my-8">
              <div className="flex-1 border-t border-border" />
              <span className="px-4 text-text-muted text-[10px] uppercase tracking-widest font-mono">
                {t("auth:register.or")}
              </span>
              <div className="flex-1 border-t border-border" />
            </div>

            {/* Login Link */}
            <p className="text-center text-text-muted text-sm font-light">
              {t("auth:register.existingAccount")}{" "}
              <Link
                to={loginPath}
                className="text-action-primary-bg hover:text-text-primary transition-colors font-medium hover:underline decoration-action-primary-bg/50 underline-offset-4"
              >
                {t("auth:register.actions.signIn")}
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
