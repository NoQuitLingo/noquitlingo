import React, { useEffect, useRef } from "react";
import { AppState, Pressable, Text } from "react-native";
import { Stack, Tabs, router, useSegments } from "expo-router";
import { useRoute } from "expo-router/react-navigation";
import {
  authService,
  REGISTRATION_CHALLENGE_MESSAGE,
  TURNSTILE_LAYOUT_MESSAGE,
  type EmailVerificationStatus,
} from "@noquitlingo/api";
import { useAuthStore } from "@noquitlingo/store";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  waitFor,
} from "expo-router/testing-library";

import VerifyEmailScreen from "../../app/auth/verify-email";
import SettingsLayout from "../../app/settings/_layout";
import { DeleteOnlineAccount } from "../features/settings/DeleteOnlineAccount";
import {
  getMobileAuthGuardRedirect,
  getMobileAuthGuardRedirectRequestKey,
} from "./authGuard";
import { useMobileAuthRedirect } from "./useMobileAuthRedirect";

jest.mock("../components/ui/NativeBottomSheet", () => ({
  NativeBottomSheet: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("react-native-webview", () => {
  const { View } = require("react-native");
  return {
    WebView: (props: object) => <View {...props} testID="security-widget" />,
  };
});
jest.mock("../lib/platform-init", () => ({
  readMobileAccountRegistry: async () => ({ activeAccountId: null }),
}));

const server = "https://learning.example.com";
const user = {
  id: "1",
  email: "current@example.com",
  username: null,
  avatar_url: null,
  role: "user" as const,
  is_active: true,
  is_verified: true,
  created_at: "2026-01-01T00:00:00Z",
};

const originalAppState = AppState.currentState;

beforeEach(() => useAuthStore.setState({ user }));
afterEach(() => {
  AppState.currentState = originalAppState;
  jest.restoreAllMocks();
  authService.setSessionScope(null);
  useAuthStore.getState()._bindSession(null);
  useAuthStore.getState()._clearSession();
  useAuthStore.setState({
    refreshUser: useAuthStore.getInitialState().refreshUser,
  });
});

function Root() {
  const currentUser = useAuthStore((state) => state.user);
  const hasUser = !!currentUser;
  const requiresVerification = Boolean(
    currentUser?.email_verification_required &&
    currentUser.is_verified !== true,
  );
  const segments = useSegments();
  const redirect = useMobileAuthRedirect();
  const sentRequest = useRef<string | null>(null);
  useEffect(() => {
    const input = { hasUser, requiresVerification, segments };
    const target = getMobileAuthGuardRedirect(input);
    if (!target) {
      sentRequest.current = null;
      return;
    }
    const key = getMobileAuthGuardRedirectRequestKey({
      ...input,
      redirectTarget: target,
    });
    if (sentRequest.current !== key && redirect(target))
      sentRequest.current = key;
  }, [hasUser, requiresVerification, redirect, segments]);

  return (
    <>
      <Stack screenOptions={{ headerShown: false, animation: "none" }} />
      {hasUser && (
        <Pressable
          testID="logout"
          onPress={() => useAuthStore.getState()._clearSession()}
        />
      )}
    </>
  );
}

it("removes authenticated Back history when the root routes logout to sign-in", async () => {
  const app = renderRouter(
    {
      _layout: Root,
      "(tabs)/_layout": () => <Tabs screenOptions={{ headerShown: false }} />,
      "(tabs)/nav": () => <Text>Home</Text>,
      "settings/_layout": SettingsLayout,
      "settings/index": () => <Text>Settings</Text>,
      "settings/account": () => <Text>Account</Text>,
      "settings/change-password": () => <Text>Change password</Text>,
      "auth/_layout": () => <Stack screenOptions={{ headerShown: false }} />,
      "auth/login": () => <Text>Sign in</Text>,
    },
    { initialUrl: "/nav" },
  );

  act(() => router.push("/settings"));
  await waitFor(() => expect(app.getPathname()).toBe("/settings"));
  act(() => router.push("/settings/account"));
  await waitFor(() => expect(app.getPathname()).toBe("/settings/account"));
  act(() => router.push("/settings/change-password"));
  await waitFor(() =>
    expect(app.getPathname()).toBe("/settings/change-password"),
  );
  expect(router.canGoBack()).toBe(true);
  act(() => router.back());
  await waitFor(() => expect(app.getPathname()).toBe("/settings/account"));

  fireEvent.press(screen.getByTestId("logout"));
  await waitFor(() => expect(app.getPathname()).toBe("/auth/login"));
  expect(screen.getByText("Sign in")).toBeTruthy();
  expect(router.canGoBack()).toBe(false);
});

function openVerification(status: Partial<EmailVerificationStatus> = {}) {
  const sessionScope = JSON.stringify([server, "test-account"]);
  authService.setSessionScope(sessionScope);
  useAuthStore.setState({
    user: { ...user, is_verified: false, email_verification_required: true },
    sessionScope,
  });
  jest.spyOn(authService, "getEmailVerificationStatus").mockResolvedValue({
    available: true,
    is_verified: false,
    code_active: true,
    attempts_remaining: 3,
    retry_after_seconds: 0,
    verification_retry_after_seconds: 0,
    turnstile_required: false,
    ...status,
  });
  return renderRouter(
    {
      _layout: Root,
      "(tabs)/nav": () => <Text>Home</Text>,
      "auth/_layout": () => <Stack screenOptions={{ headerShown: false }} />,
      "auth/login": () => <Text>Sign in</Text>,
      "auth/verify-email": VerifyEmailScreen,
    },
    { initialUrl: "/auth/verify-email" },
  );
}

it("explains a failed security check while mandatory verification counts down", async () => {
  AppState.currentState = "active";
  jest
    .spyOn(authService, "getSecurityRetry")
    .mockResolvedValue({ retry_after_seconds: 0 });
  jest
    .spyOn(authService, "reportSecurityFailure")
    .mockResolvedValue({ retry_after_seconds: 60 });
  const send = jest
    .spyOn(authService, "sendEmailVerification")
    .mockRejectedValue(new Error("Unexpected send"));
  openVerification({
    code_active: false,
    attempts_remaining: 0,
    turnstile_required: true,
    turnstile_site_key: "public-key",
    challenge_page_url: "https://app.example/auth/bot-check",
  });
  fireEvent.press(await screen.findByRole("button", { name: "Send code" }));
  fireEvent(
    await screen.findByTestId("registration-challenge-slot"),
    "layout",
    {
      nativeEvent: { layout: { width: 320 } },
    },
  );
  const widget = await screen.findByTestId("security-widget");
  const url = widget.props.source.uri;
  const requestId = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "request_id",
  );
  const message = (payload: object) =>
    fireEvent(widget, "message", {
      nativeEvent: { url, data: JSON.stringify({ requestId, ...payload }) },
    });
  message({ type: TURNSTILE_LAYOUT_MESSAGE, size: "normal" });
  message({ type: REGISTRATION_CHALLENGE_MESSAGE, status: "error" });

  expect(await screen.findByTestId("native-notice")).toHaveTextContent(
    "Security check failed. No code was sent.",
  );
  expect(screen.getByRole("button", { name: /Try again in/ })).toBeDisabled();
  expect(screen.queryByTestId("security-widget")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("retries only the profile when verification succeeds before the account updates", async () => {
  const confirm = jest
    .spyOn(authService, "confirmEmailVerification")
    .mockResolvedValue({ is_verified: true });
  const refreshUser = jest.fn(async () => {});
  useAuthStore.setState({ refreshUser });
  const app = openVerification();
  fireEvent.changeText(
    await screen.findByLabelText("Verification code"),
    "123456",
  );
  fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  const retry = await screen.findByRole("button", { name: "Refresh" });
  expect(refreshUser).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText("Verification code")).toBeNull();
  expect(app.getPathname()).toBe("/auth/verify-email");

  refreshUser.mockImplementationOnce(async () =>
    useAuthStore.setState({ user }),
  );
  fireEvent.press(retry);
  await waitFor(() => expect(app.getPathname()).toBe("/nav"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(refreshUser).toHaveBeenCalledTimes(3);
  expect(router.canGoBack()).toBe(false);
});

it("leaves email verification on logout before the remote request finishes", async () => {
  const pending = Promise.withResolvers<void>();
  jest.spyOn(authService, "logout").mockReturnValue(pending.promise);
  const app = openVerification();

  expect(screen.queryByText("Log out")).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Log out" }));
  expect(authService.logout).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(app.getPathname()).toBe("/auth/login"));
  expect(screen.getByText("Sign in")).toBeVisible();
  expect(router.canGoBack()).toBe(false);
  await act(async () => pending.resolve());
});

it("keeps the same sign-in entry when confirmed deletion finishes device cleanup", async () => {
  const cleanup = Promise.withResolvers<void>();
  const loginEntries = new Set<string>();
  authService.setSessionScope(JSON.stringify([server, "test-account"]));
  jest.spyOn(authService, "deleteAccount").mockImplementation(async () => {
    // Acceptance withdraws the session before the device finishes cleanup.
    authService.setSessionScope(null);
    useAuthStore.getState()._clearSession();
    await cleanup.promise;
    return { user_id: user.id, request_id: "test-delete", status: "complete" };
  });

  const app = renderRouter(
    {
      _layout: Root,
      "settings/_layout": SettingsLayout,
      "settings/account": () => (
        <DeleteOnlineAccount email={user.email} server={server} />
      ),
      "settings/change-password": () => <Text>Change password</Text>,
      "auth/_layout": () => <Stack screenOptions={{ headerShown: false }} />,
      "auth/login": function SignIn() {
        const { key } = useRoute();
        useEffect(() => {
          loginEntries.add(key);
        }, [key]);
        return <Text>Sign in</Text>;
      },
    },
    { initialUrl: "/settings/account" },
  );

  fireEvent.press(screen.getByText("Delete account"));
  fireEvent.changeText(
    screen.getByLabelText("Current password"),
    "fixture-password",
  );
  fireEvent.press(screen.getAllByText("Delete account").at(-1)!);
  await waitFor(() => expect(app.getPathname()).toBe("/auth/login"));
  expect(await screen.findByText("Sign in")).toBeVisible();
  const beforeCleanup = new Set(loginEntries);

  await act(async () => cleanup.resolve());

  // A second replace can animate another login screen at the same pathname.
  expect(app.getPathname()).toBe("/auth/login");
  expect(loginEntries).toEqual(beforeCleanup);
  expect(router.canGoBack()).toBe(false);
});
