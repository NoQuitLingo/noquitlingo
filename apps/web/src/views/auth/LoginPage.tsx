/**
 * Login Page - Modern glassmorphism design
 */
import { useState, useEffect, type FormEvent } from "react";
import { useNavigate, Link, useLocation } from "react-router-dom";
import { Mail, Lock, ChevronDown, Server, ArrowRight, Users } from "lucide-react";
import { normalizeBackendOrigin } from "@lumoralingo/shared";
import { AuthTopBar } from "../../components/layout/AuthTopBar";
import { getDesktopWindowControls } from "../../components/layout/desktopTitlebar";
import { Input, Button } from "../../components/ui";
import { useAuth } from "../../context/AuthContext";
import { useGlobalState } from "../../context/GlobalContext";
import {
  activateAccountById,
  checkRegistrationStatus,
  getCurrentUser,
  initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage,
} from "../../api/auth";
import { readAccountRegistry } from "../../auth/accountProfiles";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";
import {
  beginLoginAccountAttempt,
  rollbackLoginAccountAttempt,
  type LoginAccountAttempt,
} from "./loginAccountPersistence";
import { isAddAccountLoginMode } from "./loginRouteMode";

const USER_SETTINGS_STORAGE_KEY = "user_settings";

interface BackendOverrideSettingsLike {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
}

function readStoredBackendSettings(): Required<BackendOverrideSettingsLike> {
  try {
    const raw = localStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { backendOverrideEnabled: false, backendBaseUrl: "" };
    }

    const parsed = JSON.parse(raw) as BackendOverrideSettingsLike;
    return {
      backendOverrideEnabled: Boolean(parsed.backendOverrideEnabled),
      backendBaseUrl: parsed.backendBaseUrl || "",
    };
  } catch {
    return { backendOverrideEnabled: false, backendBaseUrl: "" };
  }
}

function persistBackendSettings(
  settings: Required<BackendOverrideSettingsLike>,
) {
  const currentRaw = localStorage.getItem(USER_SETTINGS_STORAGE_KEY);
  let current: Record<string, unknown> = {};
  if (currentRaw) {
    try {
      current = JSON.parse(currentRaw) as Record<string, unknown>;
    } catch {
      current = {};
    }
  }
  localStorage.setItem(
    USER_SETTINGS_STORAGE_KEY,
    JSON.stringify({
      ...current,
      backendOverrideEnabled: settings.backendOverrideEnabled,
      backendBaseUrl: settings.backendBaseUrl,
    }),
  );
}

interface AuthContextValue {
  login: (email: string, password: string) => Promise<void>;
  setUser?: (nextUser: unknown | null) => void;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, setUser } = useAuth() as AuthContextValue;
  const isAddAccountMode = isAddAccountLoginMode(location.search);
  const {
    actions: { updateSetting },
  } = useGlobalState();
  const [savedAccountRegistry, setSavedAccountRegistry] = useState(() =>
    readAccountRegistry(),
  );
  const [appliedConnectionSettings, setAppliedConnectionSettings] = useState(
    () => readStoredBackendSettings(),
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [registrationAllowed, setRegistrationAllowed] = useState(true);
  const [connectionPanelOpen, setConnectionPanelOpen] = useState(false);
  const [backendOverrideEnabled, setBackendOverrideEnabled] = useState(
    () => appliedConnectionSettings.backendOverrideEnabled,
  );
  const [backendBaseUrl, setBackendBaseUrl] = useState(
    () => appliedConnectionSettings.backendBaseUrl,
  );
  const [connectionMessage, setConnectionMessage] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(
    null,
  );
  const [savedAccountsOpen, setSavedAccountsOpen] = useState(false);

  useEffect(() => {
    initializeAuthBaseUrlFromStorage();
    setSavedAccountRegistry(readAccountRegistry());
  }, []);

  useEffect(() => {
    checkRegistrationStatus()
      .then((status) => {
        setRegistrationAllowed(status.registration_allowed);
      })
      .catch(() => {
        setRegistrationAllowed(false);
      });
  }, []);

  const applyConnectionSettings = (
    nextSettings: Required<BackendOverrideSettingsLike>,
    successMessage: string,
  ) => {
    persistBackendSettings(nextSettings);
    initializeAuthBaseUrlFromSettings(nextSettings);
    updateSetting(
      "backendOverrideEnabled",
      nextSettings.backendOverrideEnabled,
    );
    updateSetting("backendBaseUrl", nextSettings.backendBaseUrl);
    setAppliedConnectionSettings(nextSettings);
    setBackendOverrideEnabled(nextSettings.backendOverrideEnabled);
    setBackendBaseUrl(nextSettings.backendBaseUrl);
    setConnectionError("");
    setConnectionMessage(successMessage);
  };

  const commitCustomBackendSettings = (successMessage?: string): boolean => {
    let normalizedBaseUrl = backendBaseUrl.trim();
    if (!normalizedBaseUrl) {
      setConnectionError("Please enter a backend base URL first.");
      return false;
    }

    try {
      normalizedBaseUrl = normalizeBackendOrigin(normalizedBaseUrl);
      applyConnectionSettings(
        {
          backendOverrideEnabled: true,
          backendBaseUrl: normalizedBaseUrl,
        },
        successMessage ?? `Connected to ${normalizedBaseUrl}`,
      );
      return true;
    } catch {
      setConnectionError(
        "Invalid URL. Use an origin like https://your-domain.com",
      );
      return false;
    }
  };

  const handleCommitCustomBackendUrl = () => {
    setConnectionMessage("");
    setConnectionError("");

    if (!backendOverrideEnabled) {
      return;
    }

    commitCustomBackendSettings();
  };

  const handleSwitchToDefaultBackend = () => {
    const preservedCustomUrl = backendBaseUrl.trim();
    applyConnectionSettings(
      {
        backendOverrideEnabled: false,
        backendBaseUrl: preservedCustomUrl,
      },
      "Using default backend routing.",
    );
  };

  const handleEnableCustomBackend = () => {
    setConnectionMessage("");
    setConnectionError("");
    setBackendOverrideEnabled(true);

    if (!backendBaseUrl.trim()) {
      return;
    }

    commitCustomBackendSettings("Using custom backend routing.");
  };

  const handleUseSavedAccount = async (accountId: string) => {
    if (loading || switchingAccountId) {
      return;
    }

    setError("");
    setConnectionError("");
    setSwitchingAccountId(accountId);
    try {
      activateAccountById(accountId);
      const nextUser = await getCurrentUser();
      if (!nextUser) {
        initializeAuthBaseUrlFromStorage();
        setSavedAccountRegistry(readAccountRegistry());
        setError("Saved session expired. Sign in again to continue.");
        return;
      }

      setUser?.(nextUser);
      navigate("/nav");
    } catch (err: unknown) {
      initializeAuthBaseUrlFromStorage();
      setSavedAccountRegistry(readAccountRegistry());
      setError(
        err instanceof Error
          ? err.message || "Failed to use saved account"
          : "Failed to use saved account",
      );
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    setConnectionError("");

    if (backendOverrideEnabled && !commitCustomBackendSettings()) {
      return;
    }

    const targetBackendOrigin = backendOverrideEnabled
      ? normalizeBackendOrigin(backendBaseUrl.trim())
      : getRuntimeOrigin();

    let loginAttempt: LoginAccountAttempt | null = null;

    loginAttempt = beginLoginAccountAttempt({
      email: email.trim(),
      backendBaseUrl: targetBackendOrigin,
    });

    activateAccountById(loginAttempt.accountId);

    setLoading(true);

    try {
      await login(email, password);
      navigate("/nav");
    } catch (err: unknown) {
      if (loginAttempt) {
        rollbackLoginAccountAttempt(loginAttempt);
        initializeAuthBaseUrlFromStorage();
      }
      if (err instanceof Error) {
        setError(err.message || "Login failed");
      } else {
        setError("Login failed");
      }
    } finally {
      setLoading(false);
    }
  };

  const savedAccounts = savedAccountRegistry.accounts.filter((account) =>
    Boolean(savedAccountRegistry.tokensByAccountId[account.id]?.accessToken),
  );
  const activeSavedAccount = savedAccounts.find(
    (account) => account.id === savedAccountRegistry.activeAccountId,
  );
  const hasDesktopTitlebar = Boolean(getDesktopWindowControls());

  return (
    <div
      className={`custom-scrollbar relative flex h-screen items-start justify-center overflow-x-hidden overflow-y-auto bg-surface-canvas font-sans ${
        hasDesktopTitlebar ? "px-4 pb-6 pt-20" : "p-4"
      }`}
      style={{ scrollbarGutter: "stable" }}
    >
      <AuthTopBar />

      {/* Animated background elements */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-1/4 left-1/4 w-[600px] h-[600px] bg-action-primary-bg/10 rounded-full blur-[120px] animate-pulse" />
        <div className="absolute bottom-1/4 right-1/4 w-[500px] h-[500px] bg-action-secondary-bg/10 rounded-full blur-[100px] animate-pulse delay-1000" />
        <div className="absolute inset-0 bg-[url('/noise.svg')] opacity-[0.03]" />
      </div>

      {/* Login Card */}
      <div className="relative w-full max-w-md z-10">
        <div className="backdrop-blur-2xl bg-surface-card/90 border border-border rounded-3xl shadow-2xl p-8 md:p-10 relative overflow-hidden group">
          {/* Subtle gradient overlay */}
          <div className="absolute inset-0 bg-gradient-to-br from-surface-card/40 to-transparent pointer-events-none" />

          <div className="relative z-10">
            {/* Header */}
            <div className="text-center mb-10">
              <div className="inline-flex p-3 rounded-2xl bg-action-primary-bg/10 border border-action-primary-bg/20 mb-6 shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.1)]">
                <span className="text-2xl font-bold text-action-primary-bg tracking-tighter">
                  LumoraLingo
                </span>
              </div>
              <h1 className="text-3xl font-serif font-bold text-text-primary mb-3 tracking-tight">
                {isAddAccountMode ? "Add Account" : "Welcome Back"}
              </h1>
              <p className="text-text-muted text-sm font-light">
                {isAddAccountMode
                  ? "Bind another account or return to an existing one."
                  : "Sign in to continue your linguistic journey."}
              </p>
              {isAddAccountMode ? (
                <Link
                  to="/nav"
                  className="mt-4 inline-flex text-[10px] font-mono uppercase tracking-wider text-action-primary-bg transition-colors hover:text-text-primary"
                >
                  Back to account manager
                </Link>
              ) : null}
            </div>

            {/* Error Message */}
            {error && (
              <div className="mb-6 p-4 bg-status-error-fg/10 border border-status-error-fg/20 rounded-xl text-status-error-fg text-xs font-mono uppercase tracking-wide flex items-center gap-3">
                <div className="w-1.5 h-1.5 rounded-full bg-status-error-fg animate-pulse" />
                {error}
              </div>
            )}

            {/* Login Form */}
            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-5">
                <div>
                  <label
                    htmlFor="email"
                    className="block text-[10px] font-bold font-mono text-text-muted uppercase mb-2 ml-1 tracking-widest"
                  >
                    Email Address
                  </label>
                  <Input
                    id="email"
                    type="email"
                    icon={Mail}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    placeholder="your@email.com"
                    className="bg-surface-card border-border focus:border-action-primary-bg/50 text-text-primary placeholder:text-text-muted h-12 rounded-xl transition-all hover:bg-surface-raised"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label
                      htmlFor="password"
                      className="block text-[10px] font-bold font-mono text-text-muted uppercase ml-1 tracking-widest"
                    >
                      Password
                    </label>
                    <button
                      type="button"
                      className="text-[10px] text-action-primary-bg/80 hover:text-action-primary-bg transition-colors font-mono uppercase tracking-wider"
                    >
                      Forgot?
                    </button>
                  </div>
                  <Input
                    id="password"
                    type="password"
                    icon={Lock}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    placeholder="••••••••"
                    className="bg-surface-card border-border focus:border-action-primary-bg/50 text-text-primary placeholder:text-text-muted h-12 rounded-xl transition-all hover:bg-surface-raised"
                  />
                </div>
              </div>

              <Button
                type="submit"
                isLoading={loading}
                fullWidth
                size="lg"
                className="h-12 bg-action-primary-bg text-text-inverse font-bold text-sm uppercase tracking-widest hover:bg-action-primary-bg/90 hover:scale-[1.02] active:scale-[0.98] transition-all rounded-xl shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.2)] hover:shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.4)]"
              >
                Sign In
              </Button>
            </form>

            <div className="mt-6 rounded-2xl border border-border bg-surface-raised/50 shadow-[inset_0_1px_0_rgb(var(--color-text-inverse-rgb)/0.04)]">
              <button
                type="button"
                onClick={() => setConnectionPanelOpen((prev) => !prev)}
                className="w-full px-4 py-3 text-left transition-colors"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Server className="h-4 w-4 text-text-muted" />
                      <span className="text-xs font-mono uppercase tracking-wider text-text-primary">
                        Connection Settings
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide ${
                          backendOverrideEnabled
                            ? "border-action-primary-bg/40 text-action-primary-bg bg-action-primary-bg/10"
                            : "border-border text-text-muted"
                        }`}
                      >
                        {backendOverrideEnabled ? "Custom" : "Default"}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[10px] font-mono uppercase tracking-wide text-text-muted">
                      {backendOverrideEnabled && backendBaseUrl.trim()
                        ? backendBaseUrl.trim()
                        : "Default backend"}
                    </p>
                  </div>
                  <ChevronDown
                    className={`h-4 w-4 text-text-muted transition-transform duration-200 ${
                      connectionPanelOpen ? "rotate-180" : ""
                    }`}
                  />
                </div>
              </button>
              {connectionPanelOpen ? (
                <div className="border-t border-border px-4 pb-4 pt-3 space-y-4">
                  <div>
                    <p className="mb-2 text-[10px] font-mono uppercase tracking-widest text-text-muted">
                      Connection Mode
                    </p>
                    <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-surface-canvas p-1">
                      <button
                        type="button"
                        onClick={handleSwitchToDefaultBackend}
                        className={`h-9 rounded-lg text-[10px] font-mono font-bold uppercase tracking-wider transition-colors ${
                          !backendOverrideEnabled
                            ? "bg-action-primary-bg text-text-inverse"
                            : "text-text-muted hover:text-text-primary"
                        }`}
                      >
                        Default
                      </button>
                      <button
                        type="button"
                        onClick={handleEnableCustomBackend}
                        className={`h-9 rounded-lg text-[10px] font-mono font-bold uppercase tracking-wider transition-colors ${
                          backendOverrideEnabled
                            ? "bg-action-primary-bg text-text-inverse"
                            : "text-text-muted hover:text-text-primary"
                        }`}
                      >
                        Custom
                      </button>
                    </div>
                  </div>

                  {backendOverrideEnabled ? (
                    <div>
                      <label
                        htmlFor="backendBaseUrl"
                        className="block text-[10px] font-bold font-mono text-text-muted uppercase mb-2 tracking-widest"
                      >
                        Backend Base URL
                      </label>
                      <Input
                        id="backendBaseUrl"
                        type="url"
                        value={backendBaseUrl}
                        onChange={(e) => {
                          setConnectionMessage("");
                          setConnectionError("");
                          setBackendBaseUrl(e.target.value);
                        }}
                        onBlur={handleCommitCustomBackendUrl}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleCommitCustomBackendUrl();
                          }
                        }}
                        placeholder="https://your-domain.com"
                        className="bg-surface-card border-border focus:border-action-primary-bg/50 text-text-primary placeholder:text-text-muted h-10 rounded-xl"
                      />
                      <p className="mt-2 text-[10px] text-text-muted font-mono uppercase tracking-wide">
                        Origin only. Do not include /api.
                      </p>
                    </div>
                  ) : null}

                  {connectionError ? (
                    <p className="text-[10px] font-mono uppercase tracking-wide text-status-error-fg">
                      {connectionError}
                    </p>
                  ) : null}

                  {connectionMessage ? (
                    <p className="text-[10px] font-mono uppercase tracking-wide text-status-success-fg">
                      {connectionMessage}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {savedAccounts.length > 0 ? (
              <div className="mt-6 rounded-2xl border border-border bg-surface-raised/50 shadow-[inset_0_1px_0_rgb(var(--color-text-inverse-rgb)/0.04)]">
                <button
                  type="button"
                  aria-expanded={savedAccountsOpen}
                  onClick={() => setSavedAccountsOpen((open) => !open)}
                  className="w-full px-4 py-3 text-left transition-colors"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Users className="h-4 w-4 text-text-muted" />
                        <span className="text-xs font-mono uppercase tracking-wider text-text-primary">
                          Signed in on this device
                        </span>
                        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide text-text-muted">
                          {savedAccounts.length} {savedAccounts.length === 1 ? "Account" : "Accounts"}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-[10px] font-mono uppercase tracking-wide text-text-muted">
                        {activeSavedAccount
                          ? `Active: ${activeSavedAccount.email}`
                          : "Switch without entering credentials"}
                      </p>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 text-text-muted transition-transform duration-200 ${
                        savedAccountsOpen ? "rotate-180" : ""
                      }`}
                    />
                  </div>
                </button>
                {savedAccountsOpen ? (
                  <div className="border-t border-border px-4 pb-4 pt-3">
                    <div
                      className="custom-scrollbar max-h-44 overflow-y-auto rounded-xl border border-border bg-surface-canvas divide-y divide-border/50"
                      style={{ scrollbarGutter: "stable" }}
                    >
                      {savedAccounts.map((account) => {
                        const isActive =
                          account.id === savedAccountRegistry.activeAccountId;
                        const isSwitching = switchingAccountId === account.id;
                        return (
                          <div
                            key={account.id}
                            className="flex items-center justify-between gap-3 px-3 py-2.5"
                          >
                            <div className="min-w-0 flex-1 text-left">
                              <p className="truncate text-sm font-medium text-text-primary">
                                {account.email}
                              </p>
                              <p className="mt-0.5 truncate text-[10px] font-mono uppercase tracking-wide text-text-muted">
                                {account.backendBaseUrl}
                              </p>
                            </div>
                            {isActive ? (
                              <span className="rounded-full bg-action-primary-bg/10 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide text-action-primary-bg">
                                Active
                              </span>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => {
                                void handleUseSavedAccount(account.id);
                              }}
                              disabled={Boolean(switchingAccountId) || loading}
                              aria-label={`${isActive ? "Continue" : "Use"} ${account.email}`}
                              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-text-primary px-3 py-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-text-inverse transition-colors hover:bg-text-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              <span>
                                {isSwitching ? "Checking" : isActive ? "Continue" : "Use"}
                              </span>
                              <ArrowRight className="h-3 w-3 text-text-inverse/70" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Register Link - Only show if registration is allowed */}
            {registrationAllowed && (
              <>
                <div className="flex items-center my-8">
                  <div className="flex-1 border-t border-border" />
                  <span className="px-4 text-text-muted text-[10px] uppercase tracking-widest font-mono">
                    or
                  </span>
                  <div className="flex-1 border-t border-border" />
                </div>

                <p className="text-center text-text-muted text-sm font-light">
                  Don&apos;t have an account?{" "}
                  <Link
                    to="/register"
                    className="text-action-primary-bg hover:text-text-primary transition-colors font-medium hover:underline decoration-action-primary-bg/50 underline-offset-4"
                  >
                    Create one now
                  </Link>
                </p>
              </>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
