// @vitest-environment-options {"url":"https://website.example/"}
import { act, render, screen, waitFor } from "@testing-library/react";
import {
  ApiError,
  authService,
  REGISTRATION_CHALLENGE_MESSAGE,
} from "@noquitlingo/api";
import userEvent from "@testing-library/user-event";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";
import { ToastProvider } from "../../components/ui/Toast";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import LoginPage from "./LoginPage";
import RegisterPage from "./RegisterPage";
const authMocks = vi.hoisted(() => ({
  login: vi.fn(),
  loginWithProvider: undefined as
    ((session: unknown) => Promise<void>) | undefined,
  getSocialSignInOptions: vi.fn(),
  startBrowserProviderSignIn: vi.fn(),
  takeBrowserProviderSignIn: vi.fn(),
  signInWithDesktopProvider: vi.fn(),
  finishSocialLogin: vi.fn(),
  finishSocialLoginWithInvitation: vi.fn(),
  continueSocialSignup: vi.fn(),
  register: vi.fn(),
  navigate: vi.fn(),
  updateSetting: vi.fn(),
  beginLoginAccountAttempt: vi.fn(),
  rollbackLoginAccountAttempt: vi.fn(),
  activateAccountById: vi.fn(),
  checkRegistrationStatus: vi.fn(),
  initializeAuthBaseUrlFromSettings: vi.fn(),
  initializeAuthBaseUrlFromStorage: vi.fn(),
  getCurrentUser: vi.fn(),
  restoreRetainedLocalAccess: vi.fn(),
  setUser: vi.fn(),
  readAccountRegistry: vi.fn(),
  scopeListeners: new Set<() => void>(),
  localOnly: false,
  desktopCloud: "",
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => authMocks.navigate,
  };
});

vi.mock("../../context/AuthContext", () => ({
  useAuth: () => ({
    login: authMocks.login,
    loginWithProvider: authMocks.loginWithProvider,
    restoreRetainedLocalAccess: authMocks.restoreRetainedLocalAccess,
    setUser: authMocks.setUser,
  }),
}));

vi.mock("../../context/DesktopRuntimeContext", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../context/DesktopRuntimeContext")
  >()),
  useOptionalDesktopRuntime: () => {
    if (authMocks.localOnly) return { desktopRuntimeMode: "local-only" };
    if (!authMocks.desktopCloud) return null;
    return {
      desktopRuntimeMode: "cloud",
      cloudChoiceAvailable: true,
      officialCloudApiOrigin: authMocks.desktopCloud,
    };
  },
}));

vi.mock("../../context/GlobalContext", () => ({
  useOptionalGlobalState: () => ({
    actions: {
      updateSetting: authMocks.updateSetting,
    },
  }),
}));

vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  getSocialSignInOptions: authMocks.getSocialSignInOptions,
  finishSocialLogin: authMocks.finishSocialLogin,
  finishSocialLoginWithInvitation: authMocks.finishSocialLoginWithInvitation,
  continueSocialSignup: authMocks.continueSocialSignup,
}));

vi.mock("./browserProviderSignIn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./browserProviderSignIn")>()),
  startBrowserProviderSignIn: authMocks.startBrowserProviderSignIn,
  takeBrowserProviderSignIn: authMocks.takeBrowserProviderSignIn,
}));

vi.mock("./desktopProviderSignIn", () => ({
  signInWithDesktopProvider: authMocks.signInWithDesktopProvider,
}));

vi.mock("../../api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/auth")>()),
  activateAccountById: authMocks.activateAccountById,
  checkRegistrationStatus: authMocks.checkRegistrationStatus,
  getCurrentUser: authMocks.getCurrentUser,
  register: authMocks.register,
  subscribeAuthSessionScope(listener: () => void) {
    authMocks.scopeListeners.add(listener);
    return () => authMocks.scopeListeners.delete(listener);
  },
  initializeAuthBaseUrlFromSettings:
    authMocks.initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage: authMocks.initializeAuthBaseUrlFromStorage,
}));

vi.mock("../../auth/accountProfiles", () => ({
  readAccountRegistry: authMocks.readAccountRegistry,
}));

vi.mock("./loginAccountPersistence", () => ({
  beginLoginAccountAttempt: authMocks.beginLoginAccountAttempt,
  rollbackLoginAccountAttempt: authMocks.rollbackLoginAccountAttempt,
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderEmailLogin() {
  return render(
    <MemoryRouter
      initialEntries={[{ pathname: "/login", state: { emailSignIn: true } }]}
    >
      <LoginPage />
    </MemoryRouter>,
  );
}

function sendSignupProof(frame: HTMLIFrameElement, token: string) {
  const url = new URL(frame.src);
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: url.origin,
        source: frame.contentWindow,
        data: {
          type: REGISTRATION_CHALLENGE_MESSAGE,
          requestId: new URLSearchParams(url.hash.slice(1)).get("request_id"),
          status: "token",
          token,
        },
      }),
    ),
  );
}

describe("LoginPage behavior", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    delete window.noQuitLingoDesktop;
    authMocks.localOnly = false;
    authMocks.desktopCloud = "";
    authMocks.login.mockReset();
    authMocks.loginWithProvider = undefined;
    authMocks.getSocialSignInOptions.mockReset();
    authMocks.startBrowserProviderSignIn.mockReset();
    authMocks.takeBrowserProviderSignIn.mockReset();
    authMocks.signInWithDesktopProvider.mockReset();
    authMocks.finishSocialLogin.mockReset();
    authMocks.finishSocialLoginWithInvitation.mockReset();
    authMocks.continueSocialSignup.mockReset();
    authMocks.navigate.mockReset();
    authMocks.updateSetting.mockReset();
    authMocks.beginLoginAccountAttempt.mockReset();
    authMocks.rollbackLoginAccountAttempt.mockReset();
    authMocks.activateAccountById.mockReset();
    authMocks.checkRegistrationStatus.mockReset();
    authMocks.initializeAuthBaseUrlFromSettings.mockReset();
    authMocks.initializeAuthBaseUrlFromStorage.mockReset();
    authMocks.getCurrentUser.mockReset();
    authMocks.restoreRetainedLocalAccess.mockReset().mockResolvedValue(false);
    authMocks.setUser.mockReset();
    authMocks.readAccountRegistry.mockReset();

    authMocks.login.mockResolvedValue(undefined);
    authMocks.register.mockReset().mockResolvedValue(undefined);
    authMocks.beginLoginAccountAttempt.mockReturnValue({
      accountId: "account-1",
    });
    authMocks.checkRegistrationStatus.mockResolvedValue({
      registration_allowed: true,
    });
    authMocks.getCurrentUser.mockResolvedValue({
      email: "reader@test.com",
      username: "Reader",
    });
    authMocks.readAccountRegistry.mockReturnValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
  });

  it("prefills the expired account and returns to its intended route after sign-in", async () => {
    const user = userEvent.setup();
    const registry = authMocks.readAccountRegistry();
    registry.activeAccountId = "account-1";
    registry.accounts = [
      {
        id: "account-1",
        email: "admin@test.com",
        backendBaseUrl: "http://localhost",
      },
    ];
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/login",
            state: {
              reauthenticate: true,
              returnTo: "/reading/book?chapter=2#sentence-3",
            },
          },
        ]}
      >
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Sign in again" })).toBeTruthy();
    expect(screen.getByLabelText(/email address/i)).toHaveValue(
      "admin@test.com",
    );
    await user.type(screen.getByLabelText("Password"), "secret-password");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(authMocks.login).toHaveBeenCalledWith(
        "admin@test.com",
        "secret-password",
      );
    });
    expect(authMocks.activateAccountById).toHaveBeenCalledWith("account-1");
    expect(authMocks.navigate).toHaveBeenCalledWith(
      "/reading/book?chapter=2#sentence-3",
      { replace: true },
    );
  });

  it.each(["google", "apple"] as const)(
    "shows the notice before %s signup and binds the displayed version to the attempt",
    async (provider) => {
      authMocks.loginWithProvider = vi.fn();
      authMocks.getSocialSignInOptions.mockResolvedValue({
        providers: ["google", "apple"],
        emailRegistrationAllowed: true,
        providerRegistrationAllowed: true,
      });
      render(
        <MemoryRouter initialEntries={["/login"]}>
          <ToastProvider>
            <LoginPage />
          </ToastProvider>
        </MemoryRouter>,
      );
      const providerButton = await screen.findByRole("button", {
        name: new RegExp(provider, "i"),
      });
      const terms = screen.getByRole("link", { name: "Terms of Use" });
      expect(terms).toHaveAttribute("href", "https://noquitlingo.com/terms");
      expect(
        screen.getByRole("link", { name: "Privacy Policy" }),
      ).toHaveAttribute("href", "https://noquitlingo.com/privacy");
      expect(
        terms.compareDocumentPosition(providerButton) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      await userEvent.click(providerButton);
      expect(authMocks.startBrowserProviderSignIn).toHaveBeenCalledWith(
        provider,
        expect.objectContaining({ kind: "login", termsVersion: "1.0" }),
        expect.any(Function),
        expect.any(AbortSignal),
      );
    },
  );

  it("lets provider-only signup recover from discovery failure without reloading on locale change", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    authMocks.checkRegistrationStatus.mockResolvedValue({
      registration_allowed: false,
    });
    authMocks.getSocialSignInOptions
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({
        providers: ["google"],
        providerInviteSignupAvailable: true,
        inviteContinuationAvailable: true,
      });
    render(
      <I18nProvider runtime={runtime}>
        <MemoryRouter initialEntries={["/register"]}>
          <ToastProvider>
            <RegisterPage />
          </ToastProvider>
        </MemoryRouter>
      </I18nProvider>,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );
    const input = await screen.findByLabelText("Enter your invitation code");
    await act(() => runtime.changeLocale("zh-CN"));
    expect(input).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Enter your invitation code"),
    ).not.toBeInTheDocument();
    expect(authMocks.checkRegistrationStatus).toHaveBeenCalledTimes(2);
    expect(authMocks.getSocialSignInOptions).toHaveBeenCalledTimes(2);
  });

  it.each(["email", "google"])(
    "checks the invitation before choosing %s and keeps the code out of navigation",
    async (method) => {
      const user = userEvent.setup();
      const origin = "https://website.example";
      authMocks.checkRegistrationStatus.mockResolvedValue({
        registration_allowed: false,
        invite_signup_available: true,
      });
      authMocks.getSocialSignInOptions.mockResolvedValue({
        providers: ["google", "apple"],
        providerInviteSignupAvailable: true,
        inviteContinuationAvailable: true,
      });
      const check = vi
        .spyOn(authService, "checkSignupInvitation")
        .mockResolvedValue(undefined);
      try {
        render(
          <MemoryRouter
            initialEntries={[
              {
                pathname: "/register",
                search: "?mode=add-account",
                state: { returnTo: "/settings" },
              },
            ]}
          >
            <ToastProvider>
              <RegisterPage />
            </ToastProvider>
          </MemoryRouter>,
        );
        const input = await screen.findByLabelText(
          "Enter your invitation code",
        );
        expect(screen.queryByRole("button", { name: /google/i })).toBeNull();
        await user.type(input, " first-invite ");
        await user.click(screen.getByRole("button", { name: "Continue" }));
        expect(check).toHaveBeenCalledWith(
          origin,
          { invitation_code: "first-invite" },
          expect.any(AbortSignal),
        );
        const email = await screen.findByRole("button", {
          name: "Continue with email",
        });
        expect(
          email.compareDocumentPosition(
            screen.getByRole("link", { name: "Terms of Use" }),
          ) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        if (method === "email") {
          await user.click(email);
          expect(authMocks.navigate).toHaveBeenCalledExactlyOnceWith(
            { pathname: "/register", search: "?mode=add-account" },
            { state: { returnTo: "/settings", signupEmail: true } },
          );
          return;
        }
        await user.click(screen.getByRole("button", { name: /google/i }));
        expect(authMocks.startBrowserProviderSignIn).toHaveBeenCalledWith(
          "google",
          {
            kind: "login",
            addAccount: true,
            previousAccount: null,
            returnTo: "/settings",
            allowInvitationContinuation: true,
            termsVersion: "1.0",
          },
          expect.any(Function),
          expect.any(AbortSignal),
          "first-invite",
        );
      } finally {
        check.mockRestore();
      }
    },
  );

  it("continues an unlinked sign-in with the original verifier instead of authorizing twice", async () => {
    const user = userEvent.setup();
    const origin = "https://website.example";
    const verifier = "a".repeat(64);
    const session = { email: "reader@example.com", user_id: 42, origin };
    authMocks.loginWithProvider = vi.fn().mockResolvedValue(undefined);
    authMocks.getSocialSignInOptions.mockResolvedValue({
      providers: ["google"],
    });
    authMocks.takeBrowserProviderSignIn.mockReturnValue({
      intent: { kind: "login", previousAccount: null, returnTo: "/reading" },
      attemptId: "b".repeat(43),
      verifier,
      inviteProvider: "google",
    });
    authMocks.finishSocialLoginWithInvitation.mockResolvedValue({
      continuation_id: "c".repeat(43),
      provider: "google",
    });
    authMocks.continueSocialSignup
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(session);
    render(
      <MemoryRouter
        initialEntries={["/login#provider-return=" + "d".repeat(43)]}
      >
        <ToastProvider>
          <LoginPage />
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: "No account found" }),
    ).toBeVisible();
    expect(authMocks.activateAccountById).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create account" }));
    await user.type(
      screen.getByLabelText("Enter your invitation code"),
      "fixture-invite",
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Can’t sign up right now.")).toBeVisible();
    expect(authMocks.navigate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(authMocks.continueSocialSignup).toHaveBeenCalledTimes(2);
    expect(authMocks.continueSocialSignup).toHaveBeenLastCalledWith(
      origin,
      {
        continuation_id: "c".repeat(43),
        verifier,
        invitation_code: "fixture-invite",
        terms_version: "1.0",
      },
      expect.any(AbortSignal),
    );
    expect(authMocks.startBrowserProviderSignIn).not.toHaveBeenCalled();
    expect(authMocks.loginWithProvider).toHaveBeenCalledWith(session);
    expect(authMocks.navigate).toHaveBeenCalledWith("/reading", {
      replace: true,
    });
  });

  it("discovers Desktop providers on the selected server and admits the callback to that server", async () => {
    const origin = "https://self-hosted.example.com";
    const session = { email: "mobile@example.com", user_id: 42, origin };
    window.noQuitLingoDesktop = {} as NonNullable<
      typeof window.noQuitLingoDesktop
    >;
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: origin,
      }),
    );
    authMocks.loginWithProvider = vi.fn().mockResolvedValue(undefined);
    authMocks.getSocialSignInOptions.mockResolvedValue({
      providers: ["google", "apple"],
      providerRegistrationAllowed: false,
    });
    const callback = deferred<typeof session>();
    authMocks.signInWithDesktopProvider.mockReturnValue(callback.promise);

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /Google/ }),
    );
    expect(authMocks.getSocialSignInOptions).toHaveBeenCalledWith(
      origin,
      "desktop",
      expect.any(AbortSignal),
    );
    expect(authMocks.signInWithDesktopProvider).toHaveBeenCalledWith(
      expect.objectContaining({ origin, provider: "google" }),
    );
    expect(authMocks.beginLoginAccountAttempt).not.toHaveBeenCalled();
    await act(() => callback.resolve(session));
    expect(authMocks.beginLoginAccountAttempt).toHaveBeenCalledExactlyOnceWith({
      email: session.email,
      backendBaseUrl: origin,
    });
    expect(authMocks.activateAccountById).toHaveBeenCalledExactlyOnceWith(
      "account-1",
    );
    expect(authMocks.loginWithProvider).toHaveBeenCalledExactlyOnceWith(
      session,
    );
  });

  it("shows only the longer countdown when signup and security waits overlap", async () => {
    vi.useFakeTimers();
    authMocks.checkRegistrationStatus.mockResolvedValue({
      registration_allowed: true,
      turnstile_required: true,
      turnstile_site_key: "public-key",
      challenge_page_url: "https://app.example/auth/bot-check",
      retry_after_seconds: 90,
    });
    const security = vi
      .spyOn(authService, "getSecurityRetry")
      .mockResolvedValue({
        retry_after_seconds: 60,
      });

    try {
      await act(async () => {
        render(
          <MemoryRouter initialEntries={["/register"]}>
            <ToastProvider>
              <RegisterPage />
            </ToastProvider>
          </MemoryRouter>,
        );
      });
      expect(screen.getAllByRole("timer")).toHaveLength(1);
      expect(screen.getByText("1m 30s")).toBeVisible();
      expect(screen.queryByText(/^Try again/)).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Create account" }),
      ).toBeDisabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(screen.getByText("30s")).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Retry security check" }),
      ).not.toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(screen.queryByRole("timer")).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Retry security check" }),
      ).toBeEnabled();
    } finally {
      security.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([true, false])(
    "registers on the selected server before the Add Account handoff (login succeeds: %s)",
    async (loginSucceeds) => {
      const user = userEvent.setup();
      const selectedOrigin = "https://selected.example";
      const returnTo = "/settings?section=accounts";
      localStorage.setItem(
        "user_settings",
        JSON.stringify({
          backendOverrideEnabled: true,
          backendBaseUrl: selectedOrigin,
        }),
      );
      const previousScope = authService.getSessionScope();
      authService.setSessionScope("existing-account-on-another-server");
      authMocks.checkRegistrationStatus.mockResolvedValue({
        registration_allowed: true,
        turnstile_required: true,
        turnstile_site_key: "public-key",
        challenge_page_url: "https://challenge.example/bot-check",
      });
      const security = vi
        .spyOn(authService, "getSecurityRetry")
        .mockResolvedValue({ retry_after_seconds: 0 });
      const registered = deferred<void>();
      const signingIn = Promise.withResolvers<void>();
      authMocks.register.mockReturnValueOnce(registered.promise);
      authMocks.login.mockReturnValueOnce(signingIn.promise);
      authMocks.activateAccountById.mockImplementation(() => {
        authService.setSessionScope("new-account-on-selected-server");
        authMocks.scopeListeners.forEach((notify) => notify());
      });
      try {
        render(
          <MemoryRouter
            initialEntries={[
              {
                pathname: "/register",
                search: "?mode=add-account",
                state: { returnTo },
              },
            ]}
          >
            <ToastProvider>
              <RegisterPage />
            </ToastProvider>
          </MemoryRouter>,
        );
        const frame = (await screen.findByTitle(
          "Security check",
        )) as HTMLIFrameElement;
        expect(authMocks.checkRegistrationStatus).toHaveBeenCalledWith({
          origin: selectedOrigin,
          signal: expect.any(AbortSignal),
        });
        expect(security).toHaveBeenCalledWith(
          expect.any(AbortSignal),
          selectedOrigin,
        );
        expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
          "href",
          "/login?mode=add-account",
        );
        sendSignupProof(frame, "fixture-proof");
        await user.type(screen.getByLabelText("Email *"), "new@test.com");
        await user.type(screen.getByLabelText("Password *"), "Password123");
        await user.type(
          screen.getByLabelText("Confirm password *"),
          "Password123",
        );
        await user.click(
          screen.getByRole("button", { name: "Create account" }),
        );
        expect(authMocks.register).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ turnstile_token: "fixture-proof" }),
          selectedOrigin,
        );
        expect(authMocks.activateAccountById).not.toHaveBeenCalled();

        await act(async () => registered.resolve());
        expect(authMocks.activateAccountById).toHaveBeenCalledWith("account-1");
        expect(authMocks.login).toHaveBeenCalledWith(
          "new@test.com",
          "Password123",
        );
        expect(authMocks.checkRegistrationStatus).toHaveBeenCalledTimes(1);
        expect(screen.getByTitle("Security check")).toBe(frame);
        expect(
          screen.getByRole("button", { name: "Creating account…" }),
        ).toBeDisabled();
        await act(async () => {
          if (loginSucceeds) signingIn.resolve();
          else signingIn.reject(new Error("Sign-in unavailable"));
        });
        if (loginSucceeds) {
          expect(authMocks.navigate).toHaveBeenCalledWith(returnTo, {
            replace: true,
          });
          expect(screen.getByTitle("Security check")).toBe(frame);
        } else {
          expect(
            screen.getByText("Account created. Sign in to continue."),
          ).toBeVisible();
          expect(authMocks.rollbackLoginAccountAttempt).toHaveBeenCalledWith({
            accountId: "account-1",
          });
          expect(authMocks.navigate).toHaveBeenCalledWith(
            "/login?mode=add-account",
            {
              replace: true,
              state: { returnTo, emailSignIn: true, fromSignup: true },
            },
          );
        }
      } finally {
        authService.setSessionScope(previousScope);
        security.mockRestore();
      }
    },
  );

  it.each(["connected", "web", "local-only"])(
    "offers invited email signup on Web and connected Desktop but not Local-Only (%s)",
    async (mode) => {
      if (mode !== "web")
        window.noQuitLingoDesktop = {} as typeof window.noQuitLingoDesktop;
      authMocks.localOnly = mode === "local-only";
      localStorage.setItem(
        "user_settings",
        JSON.stringify({
          backendOverrideEnabled: true,
          backendBaseUrl: "https://selected.example",
        }),
      );
      authMocks.checkRegistrationStatus.mockResolvedValue({
        registration_allowed: false,
        invite_signup_available: true,
      });
      await act(async () => {
        render(
          <MemoryRouter initialEntries={["/login"]}>
            <LoginPage />
          </MemoryRouter>,
        );
      });
      const createAccount = screen.queryByRole("button", {
        name: "Create account",
      });
      expect(Boolean(createAccount)).toBe(mode !== "local-only");
      if (mode === "web") {
        expect(createAccount).toHaveAccessibleDescription("Have an invite?");
      }
      expect(authMocks.checkRegistrationStatus).toHaveBeenCalledTimes(
        mode === "local-only" ? 0 : 1,
      );
    },
  );

  it("submits an invitation with the selected server's proof and allows an invalid code to be replaced", async () => {
    const user = userEvent.setup();
    const origin = "https://invite-only.example";
    window.noQuitLingoDesktop = {} as typeof window.noQuitLingoDesktop;
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: origin,
      }),
    );
    authMocks.checkRegistrationStatus.mockResolvedValue({
      registration_allowed: false,
      invite_signup_available: true,
      turnstile_required: true,
      turnstile_site_key: "public-key",
      challenge_page_url: `${origin}/bot-check`,
    });
    authMocks.register.mockRejectedValueOnce(
      new ApiError(403, "Raw server response", undefined, {
        code: "auth.invite.invalid",
        params: {},
        retryable: false,
      }),
    );
    const security = vi
      .spyOn(authService, "getSecurityRetry")
      .mockResolvedValue({ retry_after_seconds: 0 });
    const check = vi
      .spyOn(authService, "checkSignupInvitation")
      .mockResolvedValue(undefined);
    try {
      render(
        <MemoryRouter initialEntries={["/register"]}>
          <ToastProvider>
            <RegisterPage />
          </ToastProvider>
        </MemoryRouter>,
      );
      const invite = await screen.findByLabelText("Enter your invitation code");
      expect(invite).toHaveAttribute("type", "password");
      expect(screen.queryByTitle("Security check")).toBeNull();
      await user.type(invite, "old-invite");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      expect(check).toHaveBeenCalledWith(
        origin,
        { invitation_code: "old-invite" },
        expect.any(AbortSignal),
      );
      const create = await screen.findByRole("button", {
        name: "Create account",
      });
      expect(create).toBeDisabled();
      expect(
        create.compareDocumentPosition(
          screen.getByRole("link", { name: "Terms of Use" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const frame = (await screen.findByTitle(
        "Security check",
      )) as HTMLIFrameElement;
      sendSignupProof(frame, "first-proof");
      await user.type(screen.getByLabelText("Email *"), "new@test.com");
      await user.type(screen.getByLabelText("Password *"), "Password123");
      await user.type(
        screen.getByLabelText("Confirm password *"),
        "Password123",
      );
      await user.click(create);
      expect(authMocks.register).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          invitation_code: "old-invite",
          turnstile_token: "first-proof",
        }),
        origin,
      );
      expect(
        await screen.findByText("Check your invitation code and try again."),
      ).toBeVisible();
      const correction = screen.getByLabelText("Enter your invitation code");
      expect(correction).toHaveValue("");
      expect(authMocks.activateAccountById).not.toHaveBeenCalled();

      await user.type(correction, " new-invite ");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      const retry = await screen.findByRole("button", {
        name: "Create account",
      });
      expect(retry).toBeDisabled();
      sendSignupProof(
        (await screen.findByTitle("Security check")) as HTMLIFrameElement,
        "second-proof",
      );
      await user.click(retry);
      expect(authMocks.register).toHaveBeenLastCalledWith(
        expect.objectContaining({
          invitation_code: "new-invite",
          turnstile_token: "second-proof",
        }),
        origin,
      );
      expect(authMocks.login).toHaveBeenCalledWith(
        "new@test.com",
        "Password123",
      );
      expect(authMocks.navigate).toHaveBeenCalledWith("/nav", {
        replace: true,
      });
      expect(screen.queryByText("Raw server response")).not.toBeInTheDocument();
    } finally {
      check.mockRestore();
      security.mockRestore();
    }
  });

  it("keeps the password requirements available after a field error", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/register"]}>
        <ToastProvider>
          <RegisterPage />
        </ToastProvider>
      </MemoryRouter>,
    );
    const passwordInput = await screen.findByLabelText("Password *");
    expect(passwordInput).toHaveAttribute("placeholder", "Create a password");
    const hint = "8–128 chars: a letter (A–Z/a–z) and a digit.";
    expect(screen.getByText(hint)).toBeVisible();
    expect(passwordInput).toHaveAccessibleDescription(hint);

    await user.type(screen.getByLabelText("Email *"), "new@test.com");
    await user.type(passwordInput, "password");
    await user.type(screen.getByLabelText("Confirm password *"), "password");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    const error = "Password must contain at least one letter and one number.";
    expect(screen.getByRole("alert")).toHaveTextContent(error);
    expect(screen.getByText(hint)).toBeVisible();
    expect(passwordInput).toHaveAccessibleDescription(`${error} ${hint}`);
  });

  it("reuses the backend selected during Desktop first-run setup", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: "https://self-hosted.example.com",
      }),
    );

    renderEmailLogin();

    expect(
      screen.getByRole("button", {
        name: /Accounts & servers self-hosted\.example\.com/i,
      }),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText(/email address/i), "admin@test.com");
    await user.type(screen.getByLabelText("Password"), "secret-password");
    await user.click(screen.getByRole("button", { name: /^sign in$/i }));

    await waitFor(() =>
      expect(authMocks.beginLoginAccountAttempt).toHaveBeenCalledWith({
        email: "admin@test.com",
        backendBaseUrl: "https://self-hosted.example.com",
      }),
    );
  });

  it.each([
    ["https://cloud.example", "NoQuitLingo Cloud"],
    ["https://previous.example", "Self-hosted server"],
  ])(
    "labels the Desktop Cloud pin at %s without changing its destination",
    async (pin, choice) => {
      const user = userEvent.setup();
      window.noQuitLingoDesktop = {} as typeof window.noQuitLingoDesktop;
      authMocks.desktopCloud = "https://cloud.example";
      localStorage.setItem(
        "user_settings",
        JSON.stringify({ backendOverrideEnabled: true, backendBaseUrl: pin }),
      );

      renderEmailLogin();
      await user.click(
        screen.getByRole("button", { name: /accounts & servers/i }),
      );
      expect(screen.getByRole("radio", { name: choice })).toBeChecked();
      await user.click(screen.getByRole("button", { name: "Close dialog" }));
      await user.type(
        screen.getByLabelText(/email address/i),
        "a@example.test",
      );
      await user.type(screen.getByLabelText("Password"), "test-only");
      await user.click(screen.getByRole("button", { name: /^sign in$/i }));
      expect(authMocks.beginLoginAccountAttempt).toHaveBeenCalledWith(
        expect.objectContaining({ backendBaseUrl: pin }),
      );
    },
  );

  it("keeps a returning Desktop password login at its selected deployment", async () => {
    window.noQuitLingoDesktop = {} as typeof window.noQuitLingoDesktop;
    vi.stubEnv("VITE_NOQUITLINGO_CLOUD_API_ORIGIN", "https://pilot.example");
    const registry = authMocks.readAccountRegistry();
    authMocks.readAccountRegistry.mockReturnValue({
      ...registry,
      activeAccountId: "legacy-reader",
      accounts: [
        {
          id: "legacy-reader",
          email: "reader@test.com",
          backendBaseUrl: "https://legacy.example/learn",
        },
      ],
    });
    try {
      const user = userEvent.setup();
      renderEmailLogin();
      await user.type(
        screen.getByLabelText(/email address/i),
        "reader@test.com",
      );
      await user.type(screen.getByLabelText("Password"), "Password123");
      await user.click(screen.getByRole("button", { name: /^sign in$/i }));
      expect(authMocks.beginLoginAccountAttempt).toHaveBeenCalledWith({
        email: "reader@test.com",
        backendBaseUrl: "https://legacy.example/learn",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["development", undefined, "https://api.noquitlingo.net"],
    ["development", "https://official.example", "https://official.example"],
    ["development", "", ""],
    ["production", undefined, ""],
  ] as const)(
    "resolves the official Desktop choice in %s with origin %s",
    async (mode, officialOrigin, expectedOrigin) => {
      window.noQuitLingoDesktop = {} as typeof window.noQuitLingoDesktop;
      vi.stubEnv("MODE", mode);
      vi.stubEnv("DEV", mode === "development");
      vi.stubEnv("VITE_NOQUITLINGO_CLOUD_API_ORIGIN", officialOrigin);
      vi.stubEnv("VITE_OFFICIAL_CLOUD_API_ORIGIN", undefined);
      try {
        const user = userEvent.setup();
        renderEmailLogin();
        await user.type(
          screen.getByLabelText(/email address/i),
          "reader@test.com",
        );
        await user.type(screen.getByLabelText("Password"), "Password123");
        await user.click(screen.getByRole("button", { name: /^sign in$/i }));

        if (expectedOrigin) {
          expect(authMocks.beginLoginAccountAttempt).toHaveBeenCalledWith({
            email: "reader@test.com",
            backendBaseUrl: expectedOrigin,
          });
        } else {
          expect(
            await screen.findByText(
              "NoQuitLingo Cloud isn't available in this desktop build.",
            ),
          ).toBeVisible();
          expect(authMocks.beginLoginAccountAttempt).not.toHaveBeenCalled();
        }
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("uses a desktop merged titlebar without authenticated navigation", () => {
    window.noQuitLingoDesktop = {
      minimizeWindow: vi.fn().mockResolvedValue(true),
      toggleMaximizeWindow: vi.fn().mockResolvedValue(true),
      closeWindow: vi.fn().mockResolvedValue(true),
    } as typeof window.noQuitLingoDesktop;

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    const titlebar = screen
      .getByRole("button", { name: "NoQuitLingo" })
      .closest("nav");

    expect(titlebar).toHaveAttribute("data-noquitlingo-app-top-nav", "true");
    expect(titlebar?.querySelector("img")?.getAttribute("src")).toBe(
      "/noquitlingo-icon-bubble.svg",
    );
    expect(
      screen.getByRole("button", { name: "Minimize window" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Maximize window" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close window" }),
    ).toBeInTheDocument();
    expect(
      titlebar?.querySelector("[data-noquitlingo-top-nav-tabs]"),
    ).toBeNull();
    expect(
      titlebar?.querySelector("[data-noquitlingo-top-nav-account]"),
    ).toBeNull();
    expect(titlebar?.parentElement?.className).toContain("pt-20");
  });

  it("uses the native macOS window buttons and moves the brand away from them", () => {
    window.noQuitLingoDesktop = {
      platform: "darwin",
      minimizeWindow: vi.fn().mockResolvedValue(true),
      toggleMaximizeWindow: vi.fn().mockResolvedValue(true),
      closeWindow: vi.fn().mockResolvedValue(true),
    } as typeof window.noQuitLingoDesktop;

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("button", { name: "Minimize window" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Maximize window" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close window" }),
    ).not.toBeInTheDocument();

    const brandRail = screen
      .getByRole("button", { name: "NoQuitLingo" })
      .closest("[data-noquitlingo-top-nav-brand]");
    expect(brandRail?.className ?? "").toContain("right-3");
    expect(brandRail?.className ?? "").not.toContain("left-3");
  });

  it("starts on Welcome and puts only the email step in navigation state", async () => {
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: "Welcome" })).toBeVisible();
    expect(screen.getByText("NoQuitLingo")).toBeVisible();
    expect(screen.queryByLabelText("Password")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in with email" }),
    );
    expect(authMocks.navigate).toHaveBeenCalledWith(
      { pathname: "/login", search: "" },
      { state: { emailSignIn: true } },
    );
  });

  it("uses the mobile-aligned sign-in hierarchy and password control", async () => {
    const user = userEvent.setup();

    renderEmailLogin();

    expect(
      screen.getByRole("heading", { name: "Sign in with email" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Continue where you left off."),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /forgot/i })).toBeNull();
    expect(screen.queryByText("Connection Settings")).toBeNull();

    const passwordInput = screen.getByLabelText("Password");
    expect(passwordInput).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(passwordInput).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(passwordInput).toHaveAttribute("type", "password");
  });

  it("opens public registration from the Welcome footer", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/login"]}>
        <LoginPage />
      </MemoryRouter>,
    );

    const createAccount = await screen.findByRole("button", {
      name: "Create account",
    });
    expect(createAccount).toHaveAccessibleDescription("New here?");
    await user.click(createAccount);
    expect(authMocks.navigate).toHaveBeenCalledWith("/register");
  });

  it("explains missing credentials without submitting", async () => {
    const user = userEvent.setup();

    renderEmailLogin();

    await user.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(screen.getByText("Enter your email.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(authMocks.login).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/email address/i)).toHaveFocus();
  });

  it("shows a login error and stays on the page when authentication fails", async () => {
    const user = userEvent.setup();
    authMocks.login.mockRejectedValueOnce(new Error("Invalid credentials"));

    renderEmailLogin();

    await user.type(screen.getByLabelText(/email address/i), "admin@test.com");
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(
      await screen.findByText("Email or password is incorrect."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Review sign-in options" }),
    ).toBeNull();
    expect(authMocks.rollbackLoginAccountAttempt).toHaveBeenCalledWith({
      accountId: "account-1",
    });
    expect(authMocks.initializeAuthBaseUrlFromStorage).toHaveBeenCalled();
    expect(authMocks.navigate).not.toHaveBeenCalled();
  });

  it("disables the submit button while login is pending", async () => {
    const user = userEvent.setup();
    const loginRequest = deferred<void>();
    authMocks.login.mockReturnValueOnce(loginRequest.promise);

    renderEmailLogin();

    await user.type(screen.getByLabelText(/email address/i), "admin@test.com");
    await user.type(screen.getByLabelText("Password"), "secret-password");

    const submitButton = screen.getByRole("button", { name: /^sign in$/i });
    await user.click(submitButton);

    await waitFor(() => expect(submitButton).toBeDisabled());
    await user.click(submitButton);

    expect(authMocks.login).toHaveBeenCalledTimes(1);

    loginRequest.resolve();
    await waitFor(() => {
      expect(authMocks.navigate).toHaveBeenCalledWith("/nav", {
        replace: true,
      });
    });
  });

  it("opens sign-in options for a recoverable login failure", async () => {
    const user = userEvent.setup();
    authMocks.login.mockRejectedValueOnce(new Error("Network request failed"));

    renderEmailLogin();

    await user.type(screen.getByLabelText(/email address/i), "admin@test.com");
    await user.type(screen.getByLabelText("Password"), "secret-password");
    await user.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(
      await screen.findByText(
        "Unable to sign in. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Review sign-in options" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Accounts & servers" }),
    ).toBeInTheDocument();
  });

  it("checks signup only for the applied server and ignores a superseded policy", async () => {
    const user = userEvent.setup();
    const previousPolicy = deferred<{ registration_allowed: boolean }>();
    const selectedPolicy = deferred<{ registration_allowed: boolean }>();
    authMocks.checkRegistrationStatus
      .mockReturnValueOnce(previousPolicy.promise)
      .mockReturnValueOnce(selectedPolicy.promise);

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole("button", { name: /accounts & servers/i }),
    );
    await user.click(screen.getByRole("radio", { name: "Self-hosted server" }));
    await user.type(
      screen.getByLabelText("Server address"),
      "https://learn.example.com/",
    );
    expect(
      screen.queryByRole("button", { name: "Create account" }),
    ).not.toBeInTheDocument();
    expect(authMocks.checkRegistrationStatus).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Save server" }));
    expect(authMocks.checkRegistrationStatus).toHaveBeenLastCalledWith({
      origin: "https://learn.example.com",
      signal: expect.any(AbortSignal),
    });
    await act(async () =>
      selectedPolicy.resolve({ registration_allowed: true }),
    );
    await act(async () =>
      previousPolicy.resolve({ registration_allowed: false }),
    );
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeVisible();

    expect(authMocks.initializeAuthBaseUrlFromSettings).toHaveBeenCalledWith({
      backendOverrideEnabled: true,
      backendBaseUrl: "https://learn.example.com",
    });
    expect(authMocks.updateSetting).toHaveBeenCalledWith(
      "backendOverrideEnabled",
      true,
    );
    expect(authMocks.updateSetting).toHaveBeenCalledWith(
      "backendBaseUrl",
      "https://learn.example.com",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: /Accounts & servers learn\.example\.com/i,
      }),
    ).toBeInTheDocument();
  });

  it("rejects a backend path instead of silently stripping it", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole("button", { name: /accounts & servers/i }),
    );
    await user.click(screen.getByRole("radio", { name: "Self-hosted server" }));
    await user.type(
      screen.getByLabelText("Server address"),
      "https://learn.example.com/api",
    );
    await user.tab();

    expect(
      screen.getByText(
        "Enter a server address such as https://learn.example.com, without /api.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save server" })).toBeDisabled();
    expect(authMocks.initializeAuthBaseUrlFromSettings).not.toHaveBeenCalled();
  });

  it("shows saved accounts in sign-in options and switches to one", async () => {
    const user = userEvent.setup();
    authMocks.readAccountRegistry.mockReturnValue({
      version: 1,
      activeAccountId: "acct-a",
      migratedLegacy: true,
      accounts: [
        {
          id: "acct-a",
          email: "active@test.com",
          backendBaseUrl: "https://active.example.com",
          status: "active",
          createdAt: "2026-04-08T00:00:00.000Z",
          lastUsedAt: "2026-04-08T00:00:00.000Z",
        },
        {
          id: "acct-b",
          email: "reader@test.com",
          backendBaseUrl: "https://reader.example.com",
          status: "active",
          createdAt: "2026-04-08T00:00:00.000Z",
          lastUsedAt: "2026-04-08T00:00:00.000Z",
        },
      ],
      tokensByAccountId: {
        "acct-a": { accessToken: "token-a", tokenExpiry: 100 },
        "acct-b": { accessToken: "token-b", tokenExpiry: 100 },
      },
    });

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.queryByText("active@test.com")).not.toBeInTheDocument();
    expect(screen.queryByText("reader@test.com")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /accounts & servers/i }),
    );

    expect(screen.getByText("Saved Accounts")).toBeInTheDocument();
    expect(screen.getByText("active@test.com")).toBeInTheDocument();
    expect(screen.getByText("reader@test.com")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /use reader@test.com/i }),
    );

    expect(authMocks.activateAccountById).toHaveBeenCalledWith("acct-b");
    expect(authMocks.restoreRetainedLocalAccess).toHaveBeenCalledOnce();
    expect(authMocks.getCurrentUser).toHaveBeenCalledOnce();
    expect(authMocks.setUser).toHaveBeenCalledWith({
      email: "reader@test.com",
      username: "Reader",
    });
    expect(authMocks.navigate).toHaveBeenCalledWith("/nav");
  });

  it("keeps the expanded saved-account list scrollable within the login viewport", async () => {
    const user = userEvent.setup();
    authMocks.readAccountRegistry.mockReturnValue({
      version: 1,
      activeAccountId: "acct-a",
      migratedLegacy: true,
      accounts: Array.from({ length: 4 }, (_, index) => ({
        id: `acct-${index}`,
        email: `reader-${index}@test.com`,
        backendBaseUrl: `https://reader-${index}.example.com`,
        status: "active",
        createdAt: "2026-04-08T00:00:00.000Z",
        lastUsedAt: "2026-04-08T00:00:00.000Z",
      })),
      tokensByAccountId: {
        "acct-0": { accessToken: "token-0", tokenExpiry: 100 },
        "acct-1": { accessToken: "token-1", tokenExpiry: 100 },
        "acct-2": { accessToken: "token-2", tokenExpiry: 100 },
        "acct-3": { accessToken: "token-3", tokenExpiry: 100 },
      },
    });

    render(
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>,
    );

    const optionsButton = screen.getByRole("button", {
      name: /accounts & servers/i,
    });
    const root = optionsButton.closest(".custom-scrollbar");

    await user.click(optionsButton);

    expect(screen.getByText("reader-3@test.com")).toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "Accounts & servers" });
    expect(dialog.className).toContain("max-h-[92dvh]");
    const dialogScroller = screen
      .getByText("reader-3@test.com")
      .closest(".custom-scrollbar");
    expect(dialogScroller?.className).toContain("overflow-y-auto");
    expect(document.body).toHaveStyle({ overflow: "hidden" });

    expect(root?.className).toContain("overflow-y-auto");
    expect(root?.className).toContain("items-start");
    expect(root?.className).toContain("h-dvh");

    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  it("preserves Add Account mode and its return destination through signup", async () => {
    const user = userEvent.setup();
    const returnTo = "/settings?section=accounts";

    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/login",
            search: "?mode=add-account",
            state: { returnTo },
          },
        ]}
      >
        <LoginPage />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("heading", { name: "Sign in to another account" }),
    ).toBeVisible();
    expect(
      screen.queryByText("Sign in with another account on this device."),
    ).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: /create account/i }),
    );
    expect(authMocks.navigate).toHaveBeenCalledWith(
      "/register?mode=add-account",
      { state: { returnTo } },
    );
    await user.click(
      screen.getByRole("button", { name: "Back to account manager" }),
    );
    expect(authMocks.navigate).toHaveBeenCalledWith(returnTo, {
      replace: true,
    });
  });
});
