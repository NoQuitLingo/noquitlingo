import React, { useEffect } from "react";
import {
  act,
  fireEvent,
  userEvent,
  within,
} from "@testing-library/react-native";
import { Text } from "react-native";
import { Link, router, Stack, useSegments } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import { authService } from "@lumoralingo/api";
import { focusManager } from "@tanstack/react-query";
import { useAuthStore, useSettingsStore } from "@lumoralingo/store";
import { mobileStorage } from "../lib/mmkvStorage";

import AuthLayout from "../../app/auth/_layout";
import AddAccountScreen from "../../app/auth/add-account";
import AddAccountRegisterRoute from "../../app/auth/add-account/register";
import RegisterScreen from "../../app/auth/register";
import { getMobileAuthGuardRedirect } from "./authGuard";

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
jest.mock("../features/auth/mobileProviderSignIn", () => ({
  mobileSocialChannel: () => null,
}));
jest.mock("react-native-webview", () => ({ WebView: "WebView" }));
jest.mock("lucide-react-native", () => ({
  AlertTriangle: "AlertTriangle",
  ArrowRight: "ArrowRight",
  Check: "Check",
  ChevronLeft: "ChevronLeft",
  Eye: "Eye",
  EyeOff: "EyeOff",
  RefreshCw: "RefreshCw",
  Settings2: "Settings2",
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
const setupKey = `lumoralingo:home-setup:v1:${verifiedScope}`;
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
  const segments = useSegments();
  const requiresVerification = Boolean(
    user?.email_verification_required && user.is_verified !== true,
  );
  const redirect = getMobileAuthGuardRedirect({
    hasUser: !!user,
    segments,
    requiresVerification,
  });
  useEffect(() => {
    if (redirect) router.replace(redirect as never);
  }, [redirect]);
  return (
    <Stack screenOptions={{ headerShown: false, animation: "none" }}>
      <Stack.Screen name="auth" />
      <Stack.Protected guard={!requiresVerification}>
        <Stack.Screen name="(tabs)/nav" />
        <Stack.Screen name="settings" />
      </Stack.Protected>
    </Stack>
  );
}

async function openRegistration(addAccount = true, waitForForm = true) {
  renderRouter(
    {
      _layout: GuardedLayout,
      "(tabs)/nav": () => <Text>Home</Text>,
      "settings/_layout": () => (
        <Stack screenOptions={{ headerShown: false }} />
      ),
      "settings/account": () => (
        <Link href="/auth/add-account">Add account</Link>
      ),
      "auth/_layout": AuthLayout,
      "auth/add-account": AddAccountScreen,
      "auth/add-account/register": AddAccountRegisterRoute,
      "auth/register": RegisterScreen,
      "auth/verify-email": () => <Text>Verify your email</Text>,
    },
    {
      initialUrl: !addAccount
        ? "/auth/register"
        : waitForForm
          ? "/settings/account"
          : "/auth/add-account/register",
    },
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
      await screen.findByPlaceholderText("Re-enter password"),
    ).toBeVisible();
  return user;
}

async function submitRegistration(
  user: Awaited<ReturnType<typeof openRegistration>>,
) {
  await fireEvent.changeText(
    screen.getByPlaceholderText("name@example.com"),
    newEmail,
  );
  await fireEvent.changeText(screen.getByLabelText("Password *"), password);
  await fireEvent.changeText(
    screen.getByPlaceholderText("Re-enter password"),
    password,
  );
  await user.press(screen.getByRole("button", { name: "Create account" }));
}

beforeEach(() => {
  useAuthStore.setState({ user: existingUser, login: mockLogin });
  useSettingsStore.setState({
    backendOverrideEnabled: true,
    backendBaseUrl: server,
  });
  mockLogin.mockReset();
  mockBeginAccount.mockReset().mockResolvedValue(attempt);
  mockRollbackAccount.mockReset().mockResolvedValue(undefined);
  jest
    .spyOn(authService, "checkRegistrationStatus")
    .mockResolvedValue(openStatus);
  jest.spyOn(authService, "register").mockResolvedValue(undefined);
});

afterEach(() => {
  mobileStorage.removeItem(setupKey);
  useAuthStore.setState(useAuthStore.getInitialState());
  useSettingsStore.setState(useSettingsStore.getInitialState());
  jest.restoreAllMocks();
});

it("opens signup from Add Account and returns to Add Account when choosing Sign in", async () => {
  const user = await openRegistration();
  await user.press(screen.getByText("Sign in"));
  expect(
    await screen.findByRole("header", { name: "Sign in to another account" }),
  ).toBeVisible();
});

it("binds a newly registered account before signing in from the public form", async () => {
  useAuthStore.setState({ user: null });
  mockLogin.mockImplementation(async () => {
    useAuthStore.setState({
      user: { ...existingUser, email: newEmail },
      sessionScope: verifiedScope,
    });
  });
  await submitRegistration(await openRegistration(false));
  expect(await screen.findByText("Home")).toBeVisible();
  expect(mockBeginAccount).toHaveBeenCalledWith({
    email: newEmail,
    backendBaseUrl: "https://learning.example.com",
  });
  expect(mockLogin).toHaveBeenCalledWith(newEmail, password);
  expect(mobileStorage.getItem(setupKey)).toBe("book");
});

it("shows a password placeholder and keeps the requirements visible while typing", async () => {
  useAuthStore.setState({ user: null });
  await openRegistration(false);
  expect(screen.getByPlaceholderText("Create a password")).toBeVisible();
  const hint = screen.getByText(
    "8–128 characters. Include a letter (A–Z or a–z) and a digit.",
  );
  expect(hint).toBeVisible();
  await fireEvent.changeText(screen.getByLabelText("Password *"), password);
  expect(hint).toBeVisible();
});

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

it("shows one countdown for overlapping signup and security waits", async () => {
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
    expect(await screen.findByRole("alert")).toBeVisible();
    const compactTime = /^(?:\d+m(?: \d+s)?|\d+s)$/;
    expect(screen.getAllByText(compactTime)).toHaveLength(1);
    expect(screen.getByText("1m 30s")).toBeVisible();
    expect(screen.queryByText(/^Try again in /)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Retry security check" }),
    ).toBeNull();

    await act(() => jest.advanceTimersByTimeAsync(60_000));
    expect(screen.getByText("30s")).toBeVisible();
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

it("rechecks a failed status while active before showing the form", async () => {
  jest.useFakeTimers();
  try {
    const check = jest.mocked(authService.checkRegistrationStatus);
    check.mockRejectedValueOnce(new Error("private status error"));
    await openRegistration(true, false);
    const notice = within(await screen.findByTestId("native-notice"));
    expect(notice.getByText("Can’t sign up right now.")).toBeVisible();
    expect(notice.queryByRole("button")).toBeNull();
    expect(screen.queryByPlaceholderText("name@example.com")).toBeNull();

    focusManager.setFocused(false);
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(check).toHaveBeenCalledTimes(1);

    focusManager.setFocused(true);
    await act(() => jest.advanceTimersByTimeAsync(4_000));
    expect(screen.getByPlaceholderText("name@example.com")).toBeVisible();
    expect(screen.queryByTestId("native-notice")).toBeNull();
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
  await user.press(screen.getByRole("button", { name: "Create account" }));
  expect(await screen.findByText("Home")).toBeVisible();
  expect(authService.register).toHaveBeenCalledWith(
    newEmail,
    password,
    "qa_reader",
    null,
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
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^We couldn’t complete registration\.$/,
    );
    expect(screen.getByDisplayValue(newEmail)).toBeVisible();
    if (step === "signup") expect(mockBeginAccount).not.toHaveBeenCalled();
    else expect(mockRollbackAccount).toHaveBeenCalledWith(attempt);
  },
);
