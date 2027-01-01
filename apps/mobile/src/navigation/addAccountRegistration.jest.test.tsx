import React, { useEffect } from "react";
import {
  act,
  fireEvent,
  userEvent,
  waitFor,
} from "@testing-library/react-native";
import { Linking, Text } from "react-native";
import { Link, router, Stack, useSegments } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import {
  ApiError,
  REGISTRATION_CHALLENGE_MESSAGE,
  authService,
  getSocialSignInOptions,
} from "@noquitlingo/api";
import { focusManager } from "@tanstack/react-query";
import { message } from "@noquitlingo/i18n";
import { useAuthStore, useSettingsStore } from "@noquitlingo/store";
import { mobileStorage } from "../lib/mmkvStorage";
import {
  dismissActiveNativeNotice,
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../components/ui/nativeNotice";

import AuthLayout from "../../app/auth/_layout";
import AddAccountScreen from "../../app/auth/add-account";
import AddAccountRegisterRoute from "../../app/auth/add-account/register";
import LoginScreen from "../../app/auth/login";
import RegisterScreen from "../../app/auth/register";
import {
  mobileSocialChannel,
  signInWithMobileProvider,
} from "../features/auth/mobileProviderSignIn";
import { hasPendingHomeIntro } from "../features/nav/useHomeSetup";
import { getMobileAuthGuardRedirect } from "./authGuard";
import { mobileRoutes } from "./routes";

const mockBeginAccount = jest.fn();
const mockRollbackAccount = jest.fn();
const mockLogin = jest.fn();

jest.mock("../lib/platform-init", () => ({
  readMobileAccountRegistry: async () => ({
    activeAccountId: null,
    accounts: [],
  }),
  getApiBaseUrl: () => "https://saved-account.example",
  beginMobileLoginAccountAttempt: (...args: unknown[]) =>
    mockBeginAccount(...args),
  rollbackMobileLoginAccountAttempt: (...args: unknown[]) =>
    mockRollbackAccount(...args),
  syncMobilePreferencesOnce: async () => undefined,
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  getSocialSignInOptions: jest.fn(),
}));
jest.mock("../features/auth/mobileProviderSignIn", () => ({
  mobileSocialChannel: jest.fn(),
  signInWithMobileProvider: jest.fn(),
  supportsMobileProvider: async () => true,
}));
jest.mock("react-native-webview", () => {
  const { View } = require("react-native");
  return {
    WebView: (props: Record<string, unknown>) => (
      <View {...props} testID="registration-challenge-webview" />
    ),
  };
});
jest.mock("lucide-react-native", () => ({
  AlertTriangle: "AlertTriangle",
  ArrowRight: "ArrowRight",
  Check: "Check",
  ChevronDown: "ChevronDown",
  ChevronLeft: "ChevronLeft",
  ChevronRight: "ChevronRight",
  Cloud: "Cloud",
  Eye: "Eye",
  EyeOff: "EyeOff",
  RefreshCw: "RefreshCw",
  Mail: "Mail",
  Server: "Server",
  X: "X",
}));

const existingUser = {
  id: "1",
  email: "current@example.com",
  username: null,
  avatar_url: null,
  role: "user" as const,
  is_active: true,
  is_verified: true,
  created_at: "2026-01-01T00:00:00Z",
};
const newEmail = "new@example.com";
const password = "fixture-pass-123";
const verifiedScope = '["https://learning.example.com","canonical-account"]';
const setupKey = `noquitlingo:home-setup:v1:${verifiedScope}`;
const server = "https://learning.example.com";
const openStatus = {
  registration_allowed: true,
  email_verification_required: false,
  turnstile_required: false,
  turnstile_site_key: null,
  challenge_page_url: null,
  retry_after_seconds: 0,
  message: "",
};
const attempt = {
  accountId: "second-account",
  createdNewAccount: true,
  previousActiveAccountId: "first-account",
};

function GuardedLayout() {
  const user = useAuthStore((state) => state.user);
  const scope = useAuthStore((state) => state.sessionScope);
  const segments = useSegments();
  const requiresVerification = Boolean(
    user?.email_verification_required && user.is_verified !== true,
  );
  const redirect = getMobileAuthGuardRedirect({
    hasUser: !!user,
    segments,
    requiresVerification,
    homeIntroPending: !!user && hasPendingHomeIntro(scope),
  });
  useEffect(() => {
    if (redirect) router.replace(redirect as never);
  }, [redirect]);
  return (
    <Stack screenOptions={{ headerShown: false, animation: "none" }}>
      <Stack.Screen name="auth" />
      <Stack.Protected guard={!requiresVerification}>
        <Stack.Screen name="(tabs)/nav" />
        <Stack.Screen name="welcome" />
        <Stack.Screen name="settings" />
      </Stack.Protected>
    </Stack>
  );
}

function renderAuthRouter(initialUrl: string) {
  return renderRouter(
    {
      _layout: GuardedLayout,
      "(tabs)/nav": () => <Text>Home</Text>,
      welcome: () => <Text>Welcome</Text>,
      "settings/_layout": () => (
        <Stack screenOptions={{ headerShown: false }} />
      ),
      "settings/account": () => (
        <Link href="/auth/add-account">Add account</Link>
      ),
      "settings/home": () => <Text>Settings</Text>,
      "auth/_layout": AuthLayout,
      "auth/login": LoginScreen,
      "auth/add-account": AddAccountScreen,
      "auth/add-account/register": AddAccountRegisterRoute,
      "auth/register": RegisterScreen,
      "auth/verify-email": () => <Text>Verify your email</Text>,
    },
    { initialUrl },
  );
}

async function openRegistration(addAccount = true, waitForForm = true) {
  renderAuthRouter(
    !addAccount
      ? "/auth/register"
      : waitForForm
        ? "/settings/account"
        : "/auth/add-account/register",
  );
  const user = userEvent.setup();
  if (addAccount && waitForForm) {
    await user.press(screen.getByText("Add account"));
    await user.press(
      await screen.findByRole("button", { name: /create account/i }),
    );
  }
  if (waitForForm)
    expect(
      await screen.findByRole("button", {
        name: "Create account",
        busy: false,
      }),
    ).toBeVisible();
  return user;
}

async function enterInvitation(code: string) {
  await fireEvent.changeText(
    await screen.findByLabelText("Enter your invitation code"),
    code,
  );
  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  });
}

async function startInvitationSignup(code: string) {
  jest.spyOn(authService, "checkSignupInvitation").mockResolvedValue(undefined);
  await fireEvent.press(
    await screen.findByRole("button", { name: "Create account" }),
  );
  await enterInvitation(code);
}

async function fillRegistration() {
  await fireEvent.changeText(
    screen.getByPlaceholderText("name@example.com"),
    newEmail,
  );
  await fireEvent.changeText(screen.getByLabelText("Password *"), password);
  await fireEvent.changeText(
    screen.getByPlaceholderText("Re-enter password"),
    password,
  );
}

async function submitRegistration(
  user: Awaited<ReturnType<typeof openRegistration>>,
) {
  await fillRegistration();
  await user.press(screen.getByRole("button", { name: "Create account" }));
}

function requireRegistrationChallenge() {
  jest.mocked(authService.checkRegistrationStatus).mockResolvedValue({
    ...openStatus,
    turnstile_required: true,
    turnstile_site_key: "public-key",
    challenge_page_url: `${server}/auth/bot-check`,
  });
  jest
    .spyOn(authService, "getSecurityRetry")
    .mockResolvedValue({ retry_after_seconds: 0 });
}

async function passRegistrationChallenge() {
  await fireEvent(screen.getByTestId("registration-challenge-slot"), "layout", {
    nativeEvent: { layout: { width: 320 } },
  });
  const view = await screen.findByTestId("registration-challenge-webview");
  const url = view.props.source.uri as string;
  const requestId = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "request_id",
  );
  await fireEvent(view, "message", {
    nativeEvent: {
      url,
      data: JSON.stringify({
        type: REGISTRATION_CHALLENGE_MESSAGE,
        requestId,
        status: "token",
        token: "fixture-proof",
      }),
    },
  });
  return url;
}

beforeEach(() => {
  resetNativeNoticesForTests();
  useAuthStore.setState({ user: existingUser, login: mockLogin });
  useSettingsStore.setState({
    backendOverrideEnabled: true,
    backendBaseUrl: server,
  });
  mockLogin.mockReset();
  jest.mocked(mobileSocialChannel).mockReset().mockReturnValue(null);
  jest.mocked(getSocialSignInOptions).mockReset();
  jest.mocked(signInWithMobileProvider).mockReset();
  mockBeginAccount.mockReset().mockResolvedValue(attempt);
  mockRollbackAccount.mockReset().mockResolvedValue(undefined);
  jest
    .spyOn(authService, "checkRegistrationStatus")
    .mockResolvedValue(openStatus);
  jest.spyOn(authService, "register").mockResolvedValue(undefined);
});

afterEach(() => {
  useAuthStore.getState()._clearSession();
  authService.setSessionScope(null);
  mobileStorage.removeItem(setupKey);
  useAuthStore.setState(useAuthStore.getInitialState());
  useSettingsStore.setState(useSettingsStore.getInitialState());
  jest.restoreAllMocks();
});

it("opens email verification after signing in to NoQuitLingo Cloud from Add Account", async () => {
  const cloudOrigin = "https://api.noquitlingo.net";
  const previousApiUrl = process.env.EXPO_PUBLIC_API_BASE_URL;
  process.env.EXPO_PUBLIC_API_BASE_URL = cloudOrigin;
  const finishLogin = Promise.withResolvers<void>();
  mockLogin.mockImplementationOnce(async () => {
    useAuthStore.setState({
      user: {
        ...existingUser,
        id: "2",
        email: newEmail,
        is_verified: false,
        email_verification_required: true,
      },
      sessionScope: JSON.stringify([cloudOrigin, "new-account"]),
    });
    await finishLogin.promise;
  });

  try {
    const app = renderAuthRouter("/settings/account");
    const user = userEvent.setup();
    await user.press(screen.getByText("Add account"));
    await user.press(await screen.findByLabelText(/Open sign-in options/));
    await user.press(screen.getByLabelText("NoQuitLingo Cloud"));
    await user.press(screen.getByText("Save server"));
    await user.press(
      screen.getByRole("button", { name: "Sign in with email" }),
    );
    fireEvent.changeText(screen.getByLabelText("Email address"), newEmail);
    fireEvent.changeText(screen.getByLabelText("Password"), password);
    await user.press(screen.getByTestId("login-submit-button"));

    expect(mockBeginAccount).toHaveBeenCalledWith({
      email: newEmail,
      backendBaseUrl: cloudOrigin,
    });
    // Let the verification-only guard take effect before login navigation.
    await act(async () => finishLogin.resolve());
    await waitFor(() => expect(app.getPathname()).toBe("/auth/verify-email"));
  } finally {
    if (previousApiUrl === undefined)
      delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = previousApiUrl;
  }
});

it("opens signup from Add Account and returns to Add Account when choosing Sign in", async () => {
  const user = await openRegistration();
  expect(authService.checkRegistrationStatus).toHaveBeenCalledTimes(1);
  await user.press(screen.getByText("Sign in"));
  expect(
    await screen.findByRole("header", { name: "Sign in to another account" }),
  ).toBeVisible();
});

it("joins the pending policy check and honors closure even when sign-in offered registration", async () => {
  jest.mocked(mobileSocialChannel).mockReturnValue("ios");
  jest.mocked(getSocialSignInOptions).mockResolvedValue({
    providers: [],
    emailRegistrationAllowed: true,
    providerRegistrationAllowed: false,
  });
  let finish!: (status: typeof openStatus) => void;
  const check = jest.mocked(authService.checkRegistrationStatus);
  check.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  renderAuthRouter("/auth/add-account");
  const create = await screen.findByRole("button", { name: /create account/i });
  expect(check).toHaveBeenCalledTimes(1);
  await userEvent.setup().press(create);
  expect(await screen.findByPlaceholderText("Re-enter password")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Checking sign-up…", busy: true }),
  ).toBeDisabled();
  expect(check).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ...openStatus, registration_allowed: false }));
  expect(screen.getByText("Sign-up is closed.")).toBeVisible();
  expect(authService.register).not.toHaveBeenCalled();
});

it("does not restart a server wait when opening a prefetched form", async () => {
  jest.mocked(authService.checkRegistrationStatus).mockResolvedValue({
    ...openStatus,
    retry_after_seconds: 60,
  });
  renderAuthRouter("/auth/add-account");
  const create = await screen.findByRole("button", { name: /create account/i });
  jest.setSystemTime(Date.now() + 10_000);
  await fireEvent.press(create);
  expect(authService.checkRegistrationStatus).toHaveBeenCalledTimes(1);
  expect(getActiveNativeNotice()).toMatchObject({
    message: message("auth:verification.wait", { seconds: 50 }),
  });
  expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
});

it("rechecks an expired policy instead of enabling signup from a stale result", async () => {
  const check = jest.mocked(authService.checkRegistrationStatus);
  check
    .mockResolvedValueOnce(openStatus)
    .mockResolvedValueOnce({ ...openStatus, registration_allowed: false });
  renderAuthRouter("/auth/add-account");
  const create = await screen.findByRole("button", { name: /create account/i });
  jest.setSystemTime(Date.now() + 31_000);
  await fireEvent.press(create);
  expect(await screen.findByText("Sign-up is closed.")).toBeVisible();
  expect(check).toHaveBeenCalledTimes(2);
});

it("discards a fresh result after switching away and back to the same server", async () => {
  const check = jest.mocked(authService.checkRegistrationStatus);
  check.mockResolvedValueOnce(openStatus).mockResolvedValue({
    ...openStatus,
    registration_allowed: false,
  });
  renderAuthRouter("/auth/add-account");
  await screen.findByRole("button", { name: /create account/i });
  await act(async () => {
    useSettingsStore.setState({ backendBaseUrl: "https://another.example" });
    useSettingsStore.setState({ backendBaseUrl: server });
  });
  expect(check).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: /create account/i })).toBeNull();
  expect(authService.register).not.toHaveBeenCalled();
});

it("restarts a pending policy check when the account changes on the same server", async () => {
  const check = jest.mocked(authService.checkRegistrationStatus);
  check.mockReturnValueOnce(new Promise(() => {}));
  renderAuthRouter("/auth/add-account");
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  await act(async () => {
    useAuthStore.setState({ user: { ...existingUser, id: "2" } });
  });
  expect(check.mock.calls[0]?.[0]?.signal?.aborted).toBe(true);
  expect(
    await screen.findByRole("button", { name: /create account/i }),
  ).toBeVisible();
  expect(check).toHaveBeenCalledTimes(2);
});

it("keeps the busy form and passed check through automatic sign-in and the Home handoff", async () => {
  useAuthStore.setState({ user: null });
  requireRegistrationChallenge();
  mockBeginAccount.mockImplementation(async () => {
    authService.setSessionScope(verifiedScope);
    useAuthStore.getState()._bindSession(verifiedScope);
    return attempt;
  });
  let finishSignIn!: () => void;
  const signInPending = new Promise<void>((resolve) => {
    finishSignIn = resolve;
  });
  mockLogin.mockImplementation(async () => {
    await signInPending;
    useAuthStore.setState({ user: { ...existingUser, email: newEmail } });
  });
  // The native stack can keep rendering signup after the guard requests Home.
  const replace = jest
    .spyOn(router, "replace")
    .mockImplementationOnce(() => {});
  const user = await openRegistration(false);
  const challengeUrl = await passRegistrationChallenge();
  await submitRegistration(user);
  await waitFor(() =>
    expect(mockLogin).toHaveBeenCalledWith(newEmail, password),
  );
  expect(mockBeginAccount).toHaveBeenCalledWith({
    email: newEmail,
    backendBaseUrl: server,
  });

  function expectPendingHandoff() {
    expect(screen.getByDisplayValue(newEmail)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Creating account…" }),
    ).toBeDisabled();
    expect(
      screen.getByTestId("registration-challenge-webview").props.source.uri,
    ).toBe(challengeUrl);
  }
  expectPendingHandoff();
  await act(async () => finishSignIn());
  expect(replace).toHaveBeenCalledWith(mobileRoutes.tabHome());
  expect(mobileStorage.getItem(setupKey)).toBe("intro");
  expectPendingHandoff();

  replace.mockRestore();
  await act(() => router.replace(mobileRoutes.tabHome() as never));
  expect(await screen.findByText("Home")).toBeVisible();
});

it("requires a new security check when a rejected signup stays open", async () => {
  useAuthStore.setState({ user: null });
  requireRegistrationChallenge();
  jest.mocked(authService.register).mockRejectedValueOnce(
    new ApiError(400, "Fixture rejection", undefined, {
      code: "request.failed",
      params: { retry_after_seconds: 0 },
      retryable: false,
    }),
  );

  const user = await openRegistration(false);
  const challengeUrl = await passRegistrationChallenge();
  await submitRegistration(user);
  expect(getActiveNativeNotice()).toMatchObject({
    message: message("auth:register.errors.accountMessage"),
    singleLine: true,
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByDisplayValue(newEmail)).toBeVisible();
  expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
  expect(await passRegistrationChallenge()).not.toBe(challengeUrl);
  expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
});

it("shows a password placeholder and keeps the requirements visible while typing", async () => {
  useAuthStore.setState({ user: null });
  await openRegistration(false);
  expect(screen.getByPlaceholderText("Create a password")).toBeVisible();
  const hint = screen.getByText("8–128 chars: a letter (A–Z/a–z) and a digit.");
  expect(hint).toBeVisible();
  await fireEvent.changeText(screen.getByLabelText("Password *"), password);
  expect(hint).toBeVisible();
});

it("rechecks a fresh invite after leaving email signup and keeps the form on rejection", async () => {
  useAuthStore.setState({ user: null });
  jest.mocked(mobileSocialChannel).mockReturnValue("ios");
  jest.mocked(getSocialSignInOptions).mockResolvedValue({
    providers: ["apple", "google"],
    providerRegistrationAllowed: false,
    emailRegistrationAllowed: false,
    providerInviteSignupAvailable: true,
    emailInviteSignupAvailable: true,
  });
  jest.mocked(authService.checkRegistrationStatus).mockResolvedValue({
    ...openStatus,
    registration_allowed: false,
    invite_signup_available: true,
  });
  jest.mocked(authService.register).mockRejectedValueOnce(
    new ApiError(403, "Fixture rejection", undefined, {
      code: "auth.invite.invalid",
      params: {},
      retryable: false,
    }),
  );

  const signupNavigation = renderAuthRouter("/auth/login");
  const user = userEvent.setup();
  const openEmailSignup = async (code: string) => {
    await startInvitationSignup(code);
    expect(signupNavigation.getPathnameWithParams()).toBe("/auth/login");
    await user.press(
      screen.getByRole("button", { name: "Continue with email" }),
    );
    expect(
      await screen.findByPlaceholderText("Re-enter password"),
    ).toBeVisible();
    expect(signupNavigation.getPathnameWithParams()).toBe("/auth/register");
    expect(
      screen.queryByRole("button", { name: /with (Apple|Google)/ }),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "Terms of Use" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeEnabled();
  };
  await openEmailSignup("first-code");
  await user.press(screen.getByText("Sign in"));
  expect(await screen.findByRole("header", { name: "Welcome" })).toBeVisible();
  await openEmailSignup(" demo-code ");
  expect(authService.checkSignupInvitation).toHaveBeenLastCalledWith(
    server,
    { invitation_code: "demo-code" },
    expect.any(AbortSignal),
  );
  await submitRegistration(user);
  expect(authService.register).toHaveBeenCalledWith(
    expect.objectContaining({
      invitation_code: "demo-code",
      terms_version: "1.0",
    }),
    server,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Check your invitation code and try again.",
  );
  await enterInvitation("replacement-code");
  expect(screen.getByDisplayValue(newEmail)).toBeVisible();
  expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
});

it("lets invited testers continue with Apple or Google directly from sign-in", async () => {
  useAuthStore.setState({ user: null });
  jest.mocked(authService.checkRegistrationStatus).mockResolvedValue({
    ...openStatus,
    registration_allowed: false,
    retry_after_seconds: 60,
  });
  jest.mocked(mobileSocialChannel).mockReturnValue("ios");
  jest.mocked(getSocialSignInOptions).mockResolvedValue({
    providers: ["apple", "google"],
    providerRegistrationAllowed: false,
    emailRegistrationAllowed: false,
    providerInviteSignupAvailable: true,
  });
  jest.mocked(signInWithMobileProvider).mockResolvedValue(null);

  const signupNavigation = renderAuthRouter("/auth/login");
  const user = userEvent.setup();
  expect(
    await screen.findByRole("button", { name: "Sign in with Apple" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Sign in with Google" }),
  ).toBeVisible();
  await startInvitationSignup("demo-code");
  expect(signupNavigation.getPathnameWithParams()).toBe("/auth/login");
  expect(screen.getByRole("link", { name: "Terms of Use" })).toBeVisible();

  await user.press(screen.getByRole("button", { name: "Continue with Apple" }));
  // Cancelling the provider sheet leaves the same code available for Google.
  await user.press(
    screen.getByRole("button", { name: "Continue with Google" }),
  );
  for (const provider of ["apple", "google"]) {
    expect(signInWithMobileProvider).toHaveBeenCalledWith(
      server,
      provider,
      expect.any(AbortSignal),
      expect.objectContaining({
        invitationCode: "demo-code",
        termsVersion: "1.0",
      }),
    );
  }
  expect(mockBeginAccount).not.toHaveBeenCalled();
});

it.each([
  { created: true, needsVerification: false, destination: "/welcome" },
  { created: false, needsVerification: false, destination: "/nav" },
  {
    created: true,
    needsVerification: true,
    destination: "/auth/verify-email",
  },
])(
  "opens $destination directly after Apple sign-in",
  async ({ created, needsVerification, destination }) => {
    useAuthStore.setState({ user: null });
    jest.mocked(mobileSocialChannel).mockReturnValue("ios");
    jest.mocked(getSocialSignInOptions).mockResolvedValue({
      providers: ["apple"],
      providerRegistrationAllowed: false,
      emailRegistrationAllowed: false,
      providerInviteSignupAvailable: true,
    });
    const appleUser = {
      ...existingUser,
      id: "2",
      email: newEmail,
      passwordless_provider: "apple" as const,
      is_verified: !needsVerification,
      email_verification_required: needsVerification,
    };
    const session = {
      origin: server,
      user_id: 2,
      email: appleUser.email,
      access_token: "fixture-access",
      refresh_token: "fixture-refresh",
      token_type: "bearer",
      expires_in: 60,
      account_created: created,
    };
    jest.mocked(signInWithMobileProvider).mockResolvedValue(session);
    const provisionalScope = '["https://learning.example.com","new-account"]';
    mockBeginAccount.mockImplementationOnce(async () => {
      authService.setSessionScope(provisionalScope);
      useAuthStore.getState()._bindSession(provisionalScope);
      return attempt;
    });
    jest.spyOn(authService, "loginWithProvider").mockResolvedValue(undefined);
    jest
      .spyOn(authService, "getCurrentUserWithAdmission")
      .mockImplementationOnce(async () => {
        authService.setSessionScope(verifiedScope);
        useAuthStore.getState()._bindSession(verifiedScope);
        return {
          user: appleUser,
          scope: verifiedScope,
          reboundFrom: provisionalScope,
          isCurrent: () => true,
        };
      });

    const replace = jest.spyOn(router, "replace");
    const setupAtPublication = jest.fn();
    const unsubscribe = useAuthStore.subscribe(({ user }) => {
      if (user?.id === appleUser.id)
        setupAtPublication(mobileStorage.getItem(setupKey));
    });
    try {
      const navigation = renderAuthRouter("/auth/login");
      if (created) await startInvitationSignup("demo-code");
      const method = created ? "Continue with Apple" : "Sign in with Apple";
      await userEvent
        .setup()
        .press(await screen.findByRole("button", { name: method }));
      await waitFor(() => expect(navigation.getPathname()).toBe(destination));
      expect(setupAtPublication).toHaveBeenNthCalledWith(
        1,
        created ? "intro" : null,
      );
      if (needsVerification) {
        // Completing verification should resume the same pending intro.
        await act(() => {
          useAuthStore.setState({ user: { ...appleUser, is_verified: true } });
        });
        await waitFor(() => expect(navigation.getPathname()).toBe("/welcome"));
      }
      if (created)
        expect(replace).not.toHaveBeenCalledWith(mobileRoutes.tabHome());
    } finally {
      unsubscribe();
    }
  },
);

it("shows no form when the server has closed sign-up", async () => {
  useAuthStore.setState({ user: null });
  jest.mocked(authService.checkRegistrationStatus).mockResolvedValue({
    ...openStatus,
    registration_allowed: false,
  });
  await openRegistration(false, false);
  expect(await screen.findByText("Sign-up is closed.")).toBeVisible();
  expect(screen.queryByPlaceholderText("name@example.com")).toBeNull();
  expect(screen.getByText("Back to sign in")).toBeVisible();
});

it("shows one notice during an overlapping signup and security wait", async () => {
  jest.useFakeTimers();
  try {
    useAuthStore.setState({ user: null });
    jest.mocked(authService.checkRegistrationStatus).mockResolvedValue({
      ...openStatus,
      turnstile_required: true,
      turnstile_site_key: "public-key",
      challenge_page_url: "https://learning.example.com/auth/bot-check",
      retry_after_seconds: 90,
    });
    jest
      .spyOn(authService, "getSecurityRetry")
      .mockResolvedValue({ retry_after_seconds: 60 });

    await openRegistration(false);
    expect(getActiveNativeNotice()).toMatchObject({
      message: message("auth:verification.wait", { seconds: 90 }),
      singleLine: true,
    });
    const compactTime = /^(?:\d+m(?: \d+s)?|\d+s)$/;
    expect(screen.queryByText(compactTime)).toBeNull();
    expect(screen.queryByText(/^Try again in /)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Retry security check" }),
    ).toBeNull();

    act(() => dismissActiveNativeNotice());
    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(getActiveNativeNotice()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Retry security check" }),
    ).toBeNull();

    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(screen.queryByText(compactTime)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Retry security check" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeDisabled();
  } finally {
    jest.useRealTimers();
  }
});

it("keeps a direct-entry draft through a failed check and retries only the status", async () => {
  let rejectStatus!: (error: Error) => void;
  const check = jest.mocked(authService.checkRegistrationStatus);
  check.mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectStatus = reject;
    }),
  );
  const user = await openRegistration(true, false);
  const pending = screen.getByRole("button", {
    name: "Checking sign-up…",
    busy: true,
  });
  expect(pending).toBeDisabled();
  await fillRegistration();
  await user.press(pending);
  await fireEvent(
    screen.getByPlaceholderText("Re-enter password"),
    "submitEditing",
  );
  expect(authService.register).not.toHaveBeenCalled();

  await act(async () => rejectStatus(new Error("private status error")));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Can’t sign up right now.",
  );
  expect(getActiveNativeNotice()).toBeNull();
  expect(screen.getByDisplayValue(newEmail)).toBeVisible();
  await user.press(screen.getByRole("button", { name: "Try again" }));
  expect(check).toHaveBeenCalledTimes(2);
  expect(getActiveNativeNotice()).toBeNull();
  expect(screen.getByDisplayValue(newEmail)).toBeVisible();
  expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
  expect(authService.register).not.toHaveBeenCalled();
});

it("bounds a stalled status check and rechecks only while active", async () => {
  jest.useFakeTimers();
  try {
    const check = jest.mocked(authService.checkRegistrationStatus);
    check.mockReturnValueOnce(new Promise(() => {}));
    await openRegistration(true, false);
    await act(() => jest.advanceTimersByTimeAsync(5_000));
    expect(check.mock.calls[0]?.[0]?.signal?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();

    focusManager.setFocused(false);
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(check).toHaveBeenCalledTimes(1);

    focusManager.setFocused(true);
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeEnabled();
    expect(getActiveNativeNotice()).toBeNull();
    expect(check).toHaveBeenCalledTimes(2);
    expect(authService.register).not.toHaveBeenCalled();
  } finally {
    focusManager.setFocused(undefined);
    jest.useRealTimers();
  }
});

it("keeps an invalid username local and submits the corrected draft", async () => {
  useAuthStore.setState({ user: null });
  mockLogin.mockImplementation(async () => {
    useAuthStore.setState({
      user: { ...existingUser, email: newEmail },
      sessionScope: verifiedScope,
    });
  });
  const user = await openRegistration(false);
  const username = screen.getByLabelText("Username (optional)");
  await fireEvent.changeText(username, "QA Reader");
  await submitRegistration(user);
  expect(screen.getByRole("alert")).toHaveTextContent(/Use 3–50 characters/);
  expect(authService.register).not.toHaveBeenCalled();

  await fireEvent.changeText(username, "  qa_reader  ");
  const opened = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  try {
    await fireEvent.press(screen.getByRole("link", { name: "Terms of Use" }));
    await fireEvent.press(screen.getByRole("link", { name: "Privacy Policy" }));
    expect(opened.mock.calls).toEqual([
      ["https://noquitlingo.com/terms"],
      ["https://noquitlingo.com/privacy"],
    ]);
    expect(authService.register).not.toHaveBeenCalled();
  } finally {
    opened.mockRestore();
  }
  await user.press(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByText("Home")).toBeVisible();
  expect(authService.register).toHaveBeenCalledWith(
    {
      email: newEmail,
      password,
      username: "qa_reader",
      turnstile_token: null,
      terms_version: "1.0",
    },
    server,
  );
});

it.each([
  [false, "Home"],
  [true, "Verify your email"],
])(
  "signs in the new account and respects email verification (required: %s)",
  async (requiresVerification, destination) => {
    mockLogin.mockImplementation(async () => {
      useAuthStore.setState({
        user: {
          ...existingUser,
          id: "2",
          email: newEmail,
          is_verified: !requiresVerification,
          email_verification_required: requiresVerification,
        },
        sessionScope: verifiedScope,
      });
    });
    await submitRegistration(await openRegistration());
    expect(await screen.findByText(destination)).toBeVisible();
    expect(mockBeginAccount).toHaveBeenCalledWith({
      email: newEmail,
      backendBaseUrl: "https://learning.example.com",
    });
    expect(mockLogin).toHaveBeenCalledWith(newEmail, password);
  },
);

it.each(["signup", "sign-in"])(
  "keeps the draft and protects the saved account if %s fails",
  async (step) => {
    const rejection = new Error("Fixture rejection");
    if (step === "signup")
      jest.mocked(authService.register).mockRejectedValueOnce(rejection);
    else mockLogin.mockRejectedValueOnce(rejection);
    await submitRegistration(await openRegistration());
    expect(getActiveNativeNotice()).toMatchObject({
      message: message("auth:verification.wait", { seconds: 60 }),
      singleLine: true,
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/^Try again in /)).toBeNull();
    expect(
      screen.getByRole("button", {
        name: step === "signup" ? "Create account" : "Sign in",
      }),
    ).toBeDisabled();
    expect(screen.getByDisplayValue(newEmail)).toBeVisible();
    if (step === "signup") expect(mockBeginAccount).not.toHaveBeenCalled();
    else expect(mockRollbackAccount).toHaveBeenCalledWith(attempt);
  },
);
