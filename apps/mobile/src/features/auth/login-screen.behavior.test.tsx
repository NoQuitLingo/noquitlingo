import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  authService,
  RequestTimeoutError,
  type SocialProvider,
} from "@noquitlingo/api";
import { onlineManager } from "@tanstack/react-query";
import { Pressable, Text } from "react-native";
import { useSettingsStore } from "@noquitlingo/store";

import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import {
  getActiveNativeDialog,
  resetNativeDialogsForTests,
} from "../../components/ui/nativeDialog";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
import { renderWithProviders } from "../../test/renderWithProviders";
import { LoginScreen } from "../../../app/auth/login";
import {
  SignupInvitationDraftProvider,
  SignupInvitationEntry,
} from "./signup-invitation";

const loginMocks = vi.hoisted(() => ({
  login: vi.fn(),
  reauthenticate: vi.fn(),
  dismissTo: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: {} as Record<string, string>,
  signedInUser: { email: "reader@test.com" } as { email: string } | null,
  socialChannel: null as "ios" | null,
  signInWithMobileProvider: vi.fn(),
  fetch: vi.fn(),
  refreshUser: vi.fn(),
  activateMobileAccountById: vi.fn(),
  beginMobileLoginAccountAttempt: vi.fn(),
  readMobileAccountRegistry: vi.fn(),
  rollbackMobileLoginAccountAttempt: vi.fn(),
  syncMobilePreferencesOnce: vi.fn(),
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  const reactNative = createReactNativeMock(ReactModule);
  const Modal = ReactModule.forwardRef<unknown, Record<string, unknown>>(
    (props, ref) => {
      const { children, visible, onDismiss, ...rest } = props;
      const wasVisible = ReactModule.useRef(visible);
      ReactModule.useEffect(() => {
        if (wasVisible.current && !visible && typeof onDismiss === "function") {
          onDismiss();
        }
        wasVisible.current = visible;
      }, [visible, onDismiss]);
      return visible
        ? ReactModule.createElement(
            "Modal",
            { ...rest, ref, visible },
            children as React.ReactNode,
          )
        : null;
    },
  );

  return {
    ...reactNative,
    AccessibilityInfo: {
      announceForAccessibility: vi.fn(),
      announceForAccessibilityWithOptions: vi.fn(),
    },
    Modal,
  };
});

vi.mock("expo-router", () => ({
  useFocusEffect: (effect: React.EffectCallback) =>
    React.useEffect(effect, [effect]),
  useLocalSearchParams: () => loginMocks.searchParams,
  useNavigation: () => ({ isFocused: () => true }),
  useRouter: () => ({
    canGoBack: () => false,
    push: loginMocks.push,
    replace: loginMocks.replace,
    dismissTo: loginMocks.dismissTo,
  }),
}));

vi.mock("expo-router/react-navigation", async () => ({
  NavigationContext: (await import("react")).createContext(null),
}));

vi.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

vi.mock("./ProviderSignInButtons", () => ({
  SignInMethodGroup: ({ children }: { children: React.ReactNode }) => children,
  SignInMethodButton: ({
    label,
    onPress,
  }: {
    label: string;
    onPress: () => void;
  }) => (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
    >
      <Text>{label}</Text>
    </Pressable>
  ),
  ProviderSignInButtons: ({
    providers,
    onPress,
  }: {
    providers: SocialProvider[];
    onPress: (provider: SocialProvider) => void;
  }) =>
    providers.map((provider) => (
      <Pressable
        key={provider}
        accessible
        accessibilityRole="button"
        accessibilityLabel={provider}
        onPress={() => onPress(provider)}
      >
        <Text>{provider}</Text>
      </Pressable>
    )),
}));

vi.mock("./mobileProviderSignIn", () => ({
  mobileSocialChannel: () => loginMocks.socialChannel,
  signInWithMobileProvider: loginMocks.signInWithMobileProvider,
  supportsMobileProvider: async () => true,
}));

vi.mock("@noquitlingo/store", async (importOriginal) => {
  const stores = await importOriginal<typeof import("@noquitlingo/store")>();
  const authState = {
    login: loginMocks.login,
    reauthenticate: loginMocks.reauthenticate,
    refreshUser: loginMocks.refreshUser,
    get user() {
      return loginMocks.signedInUser;
    },
    sessionScope: "backend/account-a",
  };
  return {
    ...stores,
    useAuthStore: Object.assign(
      (selector: (state: typeof authState) => unknown) => selector(authState),
      { getState: () => authState },
    ),
  };
});

vi.mock("../../lib/platform-init", () => ({
  activateMobileAccountById: loginMocks.activateMobileAccountById,
  beginMobileLoginAccountAttempt: loginMocks.beginMobileLoginAccountAttempt,
  detectExpoApiBaseUrl: () => "http://127.0.0.1:8000",
  // A saved account can keep the runtime on this backend after selection.
  getApiBaseUrl: () => "https://self-hosted.example.com",
  readMobileAccountRegistry: loginMocks.readMobileAccountRegistry,
  rollbackMobileLoginAccountAttempt:
    loginMocks.rollbackMobileLoginAccountAttempt,
  syncMobilePreferencesOnce: loginMocks.syncMobilePreferencesOnce,
}));

vi.mock("../../navigation/authGuard", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../navigation/authGuard")>();
  return {
    ...actual,
    getMobileLoginSuccessRedirect: (
      input: Parameters<typeof actual.getMobileLoginSuccessRedirect>[0],
    ) => actual.getMobileLoginSuccessRedirect(input) ?? "/nav",
  };
});

vi.mock("../../lib/sseAuthCache", () => ({
  invalidateAuthenticatedSseHeader: vi.fn(),
  warmAuthenticatedSseHeader: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function advanceDiscovery(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const inviteOnlyStatus = {
  registration_allowed: false,
  invite_signup_available: true,
};

const appleInviteOnlyPolicy = {
  providers: ["apple"],
  email_registration_allowed: false,
  provider_registration_allowed: false,
  provider_invite_signup_available: true,
};

function renderInvitationLogin() {
  return renderWithProviders(
    <SignupInvitationDraftProvider>
      <LoginScreen />
    </SignupInvitationDraftProvider>,
  );
}

function chooseEmail() {
  fireEvent.press(screen.getByRole("button", { name: "Sign in with email" }));
}

async function submitInvitation(code: string) {
  fireEvent.changeText(
    screen.getByLabelText("Enter your invitation code"),
    code,
  );
  await act(async () => fireEvent.press(screen.getByText("Continue")));
}

const loginAttempt = {
  accountId: "account-1",
  createdNewAccount: true,
  previousActiveAccountId: null,
};

describe("LoginScreen behavior", () => {
  beforeEach(() => {
    resetNativeDialogsForTests();
    resetNativeNoticesForTests();
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "");
    loginMocks.signedInUser = { email: "reader@test.com" };
    loginMocks.login.mockReset();
    loginMocks.reauthenticate.mockReset().mockResolvedValue(undefined);
    loginMocks.dismissTo.mockReset();
    loginMocks.push.mockReset();
    loginMocks.replace.mockReset();
    useSettingsStore.setState({
      backendBaseUrl: "",
      backendOverrideEnabled: false,
    });
    loginMocks.refreshUser.mockReset();
    loginMocks.activateMobileAccountById.mockReset();
    loginMocks.beginMobileLoginAccountAttempt
      .mockReset()
      .mockResolvedValue(loginAttempt);
    loginMocks.readMobileAccountRegistry.mockReset();
    loginMocks.rollbackMobileLoginAccountAttempt.mockReset();
    loginMocks.syncMobilePreferencesOnce.mockReset();
    loginMocks.searchParams = {};
    loginMocks.socialChannel = null;
    loginMocks.signInWithMobileProvider.mockReset().mockResolvedValue(null);
    loginMocks.fetch.mockReset().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", loginMocks.fetch);
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;

    loginMocks.login.mockResolvedValue(undefined);
    loginMocks.refreshUser.mockResolvedValue(undefined);
    loginMocks.syncMobilePreferencesOnce.mockResolvedValue(undefined);
    loginMocks.activateMobileAccountById.mockResolvedValue({
      activeAccountId: "acct-b",
    });
    loginMocks.readMobileAccountRegistry.mockResolvedValue({
      version: 1,
      activeAccountId: null,
      migratedLegacy: true,
      accounts: [],
      tokensByAccountId: {},
    });
  });

  afterEach(() => {
    resetNativeDialogsForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("recovers both iOS buttons on the same build origin after an early transport failure", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://native.test/");
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    loginMocks.fetch
      .mockRejectedValueOnce(new TypeError("Network request failed"))
      .mockResolvedValueOnce(Response.json({ registration_allowed: false }))
      .mockResolvedValueOnce(
        Response.json({
          providers: ["google", "apple"],
          email_registration_allowed: false,
          provider_registration_allowed: false,
        }),
      );

    renderWithProviders(<LoginScreen />);
    await advanceDiscovery(0);
    expect(loginMocks.fetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "google" })).toBeNull();
    expect(screen.queryByText("Create account")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign in with email" }),
    ).toBeTruthy();

    await advanceDiscovery(5_000);
    expect(screen.getByRole("button", { name: "google" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "apple" })).toBeTruthy();
    expect(screen.queryByText("Create account")).toBeNull();
    const url = "https://native.test/api/auth/social/providers?channel=ios";
    expect(loginMocks.fetch.mock.calls.map(([target]) => target)).toEqual([
      url,
      "https://native.test/api/auth/registration-status",
      url,
    ]);
  });

  it("pauses recovery while disconnected and stops after two retries", async () => {
    vi.useFakeTimers();
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    loginMocks.fetch.mockRejectedValue(new TypeError("Network request failed"));
    renderWithProviders(<LoginScreen />);
    await advanceDiscovery(0);
    onlineManager.setOnline(false);
    try {
      await advanceDiscovery(60_000);
      expect(loginMocks.fetch).toHaveBeenCalledTimes(2);
    } finally {
      onlineManager.setOnline(true);
    }
    await advanceDiscovery(60_000);
    expect(loginMocks.fetch).toHaveBeenCalledTimes(4);
    expect(screen.queryByRole("button", { name: "apple" })).toBeNull();
    expect(screen.queryByText("Create account")).toBeNull();
  });

  it("cancels the old server's retry and stops on a denial from the new server", async () => {
    vi.useFakeTimers();
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://native.test");
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    loginMocks.fetch
      .mockRejectedValueOnce(new TypeError("Network request failed"))
      .mockResolvedValueOnce(Response.json({ registration_allowed: true }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ registration_allowed: true }));
    renderWithProviders(<LoginScreen />);
    await advanceDiscovery(0);
    await act(() => {
      useSettingsStore.setState({
        backendBaseUrl: "https://self-hosted.example.com",
        backendOverrideEnabled: true,
      });
    });
    await advanceDiscovery(60_000);
    expect(loginMocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://native.test/api/auth/social/providers?channel=ios",
      "https://native.test/api/auth/registration-status",
      "https://self-hosted.example.com/api/auth/social/providers?channel=ios",
      "https://self-hosted.example.com/api/auth/registration-status",
    ]);
    expect(screen.queryByText("Create account")).toBeNull();
  });

  it("uses the chosen server's confirmed sign-up policy and supports older servers", async () => {
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    const response = deferred<Response>();
    loginMocks.fetch
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(Response.json({ registration_allowed: true }))
      .mockResolvedValueOnce(Response.json({ providers: ["apple"] }))
      .mockResolvedValueOnce(Response.json({ registration_allowed: true }));

    renderWithProviders(<LoginScreen />);
    expect(screen.queryByText("Create account")).toBeNull();
    response.resolve(
      Response.json({
        providers: ["apple"],
        email_registration_allowed: false,
        provider_registration_allowed: false,
      }),
    );
    expect(await screen.findByRole("button", { name: "apple" })).toBeTruthy();
    expect(
      screen.queryByText("Existing NoQuitLingo accounts only."),
    ).toBeNull();
    expect(screen.queryByText("Create account")).toBeNull();
    expect(getActiveNativeDialog()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign in with email" }),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Terms of Use" })).toBeNull();

    await act(() => {
      useSettingsStore.setState({
        backendBaseUrl: "https://self-hosted.example.com",
        backendOverrideEnabled: true,
      });
    });
    expect(await screen.findByText("Create account")).toBeTruthy();
    // Legacy email registration status does not grant provider signup.
    expect(screen.queryByRole("link", { name: "Terms of Use" })).toBeNull();
    expect(getActiveNativeDialog()).toBeNull();
    expect(loginMocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.noquitlingo.net/api/auth/social/providers?channel=ios",
      "https://api.noquitlingo.net/api/auth/registration-status",
      "https://self-hosted.example.com/api/auth/social/providers?channel=ios",
      "https://self-hosted.example.com/api/auth/registration-status",
    ]);
  });

  it("only asks for an invitation after choosing Create account", async () => {
    loginMocks.signedInUser = null;
    const status = deferred<Response>();
    loginMocks.fetch.mockReturnValueOnce(status.promise);
    renderInvitationLogin();
    expect(screen.queryByText("Create account")).toBeNull();
    fireEvent.press(screen.getByLabelText(/Open sign-in options/));
    await act(async () => status.resolve(Response.json(inviteOnlyStatus)));
    fireEvent.press(screen.getByLabelText("Close sign-in options"));
    expect(getActiveNativeDialog()).toBeNull();
    expect(screen.queryByLabelText("Enter your invitation code")).toBeNull();
    fireEvent.press(screen.getByText("Create account"));
    expect(
      screen.getByLabelText("Enter your invitation code").props.secureTextEntry,
    ).toBe(true);
    fireEvent.press(screen.getByText("Cancel"));
    expect(screen.getByText("Welcome")).toBeTruthy();
    expect(loginMocks.push).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText("Create account"));
    loginMocks.fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await submitInvitation(" invite-code ");
    expect(loginMocks.fetch).toHaveBeenLastCalledWith(
      "https://api.noquitlingo.net/api/auth/invitations/check",
      expect.objectContaining({
        method: "POST",
        credentials: "omit",
        body: JSON.stringify({ invitation_code: "invite-code" }),
      }),
    );
    expect(loginMocks.push).toHaveBeenCalledWith("/auth/register");
  });

  it("ignores a pending invitation check after switching servers", async () => {
    loginMocks.signedInUser = null;
    const check = deferred<Response>();
    loginMocks.fetch
      .mockResolvedValueOnce(Response.json(inviteOnlyStatus))
      .mockReturnValueOnce(check.promise)
      .mockResolvedValueOnce(Response.json({ registration_allowed: true }));
    renderInvitationLogin();
    fireEvent.press(await screen.findByText("Create account"));
    await submitInvitation("old-code");
    await act(() => {
      useSettingsStore.setState({
        backendBaseUrl: "https://self-hosted.example.com",
        backendOverrideEnabled: true,
      });
    });
    expect(await screen.findByText("Create account")).toBeTruthy();
    expect(screen.getByText("self-hosted.example.com")).toBeTruthy();
    await act(async () => check.resolve(new Response(null, { status: 204 })));
    expect(loginMocks.push).not.toHaveBeenCalled();
  });

  it("lets returning users sign in without entering an invitation", async () => {
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    loginMocks.fetch.mockResolvedValueOnce(
      Response.json(appleInviteOnlyPolicy),
    );
    renderInvitationLogin();
    const apple = await screen.findByRole("button", { name: "apple" });
    expect(screen.queryByLabelText("Enter your invitation code")).toBeNull();
    expect(screen.queryByRole("link", { name: "Terms of Use" })).toBeNull();
    await act(async () => fireEvent.press(apple));
    expect(loginMocks.signInWithMobileProvider).toHaveBeenCalledWith(
      "https://api.noquitlingo.net",
      "apple",
      expect.any(AbortSignal),
      expect.objectContaining({
        invitationCode: undefined,
        termsVersion: undefined,
      }),
    );
  });

  it("requires explicit account creation before submitting a provider invitation", async () => {
    const submit = vi.fn();
    renderWithProviders(
      <SignupInvitationEntry
        origin="https://native.test"
        provider="apple"
        onCancel={vi.fn()}
        onSubmit={submit}
      />,
    );
    expect(
      screen.getByRole("header", { name: "No account found" }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Enter your invitation code")).toBeNull();
    fireEvent.press(screen.getByText("Create account"));
    expect(screen.getByRole("link", { name: "Terms of Use" })).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.changeText(
      screen.getByLabelText("Enter your invitation code"),
      " invite-code ",
    );
    await act(async () => fireEvent.press(screen.getByText("Create account")));
    expect(submit).toHaveBeenCalledWith("invite-code");
    // A continuation submits once, without a separate availability request.
    expect(loginMocks.fetch).not.toHaveBeenCalled();
  });

  it("returns to code entry when a legacy provider signup rejects the invitation", async () => {
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    loginMocks.fetch.mockResolvedValueOnce(
      Response.json(appleInviteOnlyPolicy),
    );
    loginMocks.signInWithMobileProvider.mockRejectedValueOnce(
      new ApiError(403, "Fixture rejection", undefined, {
        code: "auth.invite.invalid",
        params: {},
        retryable: false,
      }),
    );
    renderInvitationLogin();
    fireEvent.press(await screen.findByText("Create account"));
    loginMocks.fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await submitInvitation("expired-code");
    await act(async () =>
      fireEvent.press(screen.getByRole("button", { name: "apple" })),
    );
    expect(getActiveNativeNotice()).toMatchObject({
      message: { id: "auth:register.errors.invalidInvitation" },
    });
    expect(
      screen.getByLabelText("Enter your invitation code").props.value,
    ).toBe("");
    loginMocks.fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await submitInvitation("replacement-code");
    await act(async () =>
      fireEvent.press(screen.getByRole("button", { name: "apple" })),
    );
    expect(loginMocks.signInWithMobileProvider).toHaveBeenLastCalledWith(
      "https://api.noquitlingo.net",
      "apple",
      expect.any(AbortSignal),
      expect.objectContaining({ invitationCode: "replacement-code" }),
    );
  });

  it("forgets a confirmed code after switching away from its server", async () => {
    loginMocks.signedInUser = null;
    loginMocks.socialChannel = "ios";
    loginMocks.fetch.mockImplementation(async () =>
      Response.json(appleInviteOnlyPolicy),
    );
    renderInvitationLogin();
    fireEvent.press(await screen.findByText("Create account"));
    loginMocks.fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await submitInvitation("original-code");
    expect(screen.getByRole("link", { name: "Terms of Use" })).toBeTruthy();

    await act(() => {
      useSettingsStore.setState({
        backendBaseUrl: "https://self-hosted.example.com",
        backendOverrideEnabled: true,
      });
    });
    await screen.findByRole("button", { name: "apple" });
    expect(screen.queryByRole("link", { name: "Terms of Use" })).toBeNull();

    await act(() =>
      useSettingsStore.setState({ backendOverrideEnabled: false }),
    );
    const apple = await screen.findByRole("button", { name: "apple" });
    await act(async () => fireEvent.press(apple));
    expect(loginMocks.signInWithMobileProvider).toHaveBeenCalledWith(
      "https://api.noquitlingo.net",
      "apple",
      expect.any(AbortSignal),
      expect.objectContaining({ invitationCode: undefined }),
    );
  });

  it.each(["google", "apple"] as const)(
    "shows the legal notice before allowing %s signup",
    async (provider) => {
      loginMocks.socialChannel = "ios";
      useSettingsStore.setState({
        backendBaseUrl: "https://self-hosted.example.com",
        backendOverrideEnabled: true,
      });
      loginMocks.fetch.mockResolvedValueOnce(
        Response.json({
          providers: [provider],
          email_registration_allowed: true,
          provider_registration_allowed: true,
        }),
      );
      renderWithProviders(<LoginScreen />);
      const providerButton = await screen.findByRole("button", {
        name: provider,
      });
      expect(
        screen.getByText(/By creating an account, you agree/),
      ).toBeTruthy();
      expect(screen.getByRole("link", { name: "Terms of Use" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Privacy Policy" })).toBeTruthy();
      await act(async () => fireEvent.press(providerButton));
      expect(loginMocks.signInWithMobileProvider).toHaveBeenCalledWith(
        "https://self-hosted.example.com",
        provider,
        expect.any(AbortSignal),
        expect.objectContaining({ termsVersion: "1.0" }),
      );
      expect(loginMocks.beginMobileLoginAccountAttempt).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["NoQuitLingo Cloud", true, "https://api.noquitlingo.net"],
    ["Self-hosted server", false, "https://self-hosted.example.com"],
  ])(
    "signs in to the selected %s",
    async (option, startsSelfHosted, origin) => {
      useSettingsStore.setState({
        backendBaseUrl: "https://self-hosted.example.com",
        backendOverrideEnabled: startsSelfHosted,
      });
      renderWithProviders(<LoginScreen forcedMode="add-account" />);

      fireEvent.press(screen.getByLabelText(/Open sign-in options/));
      fireEvent.press(screen.getByLabelText(option));
      fireEvent.press(screen.getByText("Save server"));
      chooseEmail();
      fireEvent.changeText(
        screen.getByLabelText("Email address"),
        "reader@test.com",
      );
      fireEvent.changeText(
        screen.getByLabelText("Password"),
        "fixture-password",
      );
      fireEvent.press(screen.getByTestId("login-submit-button"));

      await waitFor(() => expect(loginMocks.replace).toHaveBeenCalled());
      expect(loginMocks.beginMobileLoginAccountAttempt).toHaveBeenCalledWith({
        backendBaseUrl: origin,
        email: "reader@test.com",
      });
    },
  );

  it.each([
    ["reader@test.com", "https://web.test/tenant"],
    ["new@test.com", "https://native.test"],
  ])(
    "selects the password backend for %s after a pilot upgrade",
    async (email, expected) => {
      vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://native.test/");
      loginMocks.signedInUser = null;
      loginMocks.readMobileAccountRegistry.mockResolvedValue({
        version: 1,
        activeAccountId: "saved",
        migratedLegacy: true,
        tokensByAccountId: {},
        accounts: [
          {
            id: "saved",
            email: "Reader@test.com",
            backendBaseUrl: "https://web.test/tenant",
          },
        ],
      });
      renderWithProviders(<LoginScreen />);
      chooseEmail();
      fireEvent.changeText(screen.getByLabelText("Email address"), email);
      fireEvent.changeText(
        screen.getByLabelText("Password"),
        "fixture-password",
      );
      fireEvent.press(screen.getByTestId("login-submit-button"));

      await waitFor(() => expect(loginMocks.login).toHaveBeenCalledOnce());
      expect(loginMocks.beginMobileLoginAccountAttempt).toHaveBeenCalledWith({
        email,
        backendBaseUrl: expected,
      });
      if (email === "new@test.com") {
        expect(loginMocks.fetch).toHaveBeenCalledWith(
          "https://native.test/api/auth/registration-status",
          expect.objectContaining({ credentials: "omit" }),
        );
      }
    },
  );

  it.each([
    [
      new ApiError(503, "private failure"),
      "auth:login.errors.serviceUnavailable",
    ],
    [new RequestTimeoutError(), "auth:login.errors.timeout"],
  ] as const)(
    "shows %s as %s and only resubmits the draft on tap",
    async (failure, notice) => {
      loginMocks.login.mockRejectedValueOnce(failure);
      renderWithProviders(<LoginScreen />);
      chooseEmail();
      fireEvent.changeText(
        screen.getByLabelText("Email address"),
        "reader@test.com",
      );
      fireEvent.changeText(screen.getByLabelText("Password"), "saved-draft");
      const submit = () =>
        fireEvent.press(screen.getByTestId("login-submit-button"));
      submit();
      await waitFor(() =>
        expect(getActiveNativeNotice()).toMatchObject({
          placement: "top",
          message: { id: notice },
        }),
      );
      expect(screen.getByDisplayValue("reader@test.com")).toBeTruthy();
      expect(screen.getByDisplayValue("saved-draft")).toBeTruthy();
      expect(loginMocks.login).toHaveBeenCalledTimes(1);
      submit();
      await waitFor(() =>
        expect(loginMocks.replace).toHaveBeenCalledWith("/nav"),
      );
      expect(loginMocks.login).toHaveBeenNthCalledWith(
        2,
        "reader@test.com",
        "saved-draft",
      );
    },
  );

  it("reauthenticates the saved owner and returns without switching accounts", async () => {
    loginMocks.searchParams = {
      mode: "reauthenticate",
      returnTo: "/settings/account",
    };
    renderWithProviders(<LoginScreen />);
    expect(screen.getByText("Sign in again")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByDisplayValue("reader@test.com").props.editable).toBe(
        false,
      ),
    );
    expect(screen.queryByLabelText(/Open sign-in options/)).toBeNull();
    expect(loginMocks.fetch).not.toHaveBeenCalled();
    expect(getActiveNativeDialog()).toBeNull();
    fireEvent.press(screen.getByLabelText("Back"));
    expect(loginMocks.dismissTo).toHaveBeenCalledWith("/settings/account");
    expect(loginMocks.reauthenticate).not.toHaveBeenCalled();
    loginMocks.dismissTo.mockClear();

    fireEvent.changeText(screen.getByLabelText("Password"), "pw123456");
    fireEvent.press(screen.getByTestId("login-submit-button"));
    await waitFor(() =>
      expect(loginMocks.dismissTo).toHaveBeenCalledWith("/settings/account"),
    );
    expect(loginMocks.reauthenticate).toHaveBeenCalledWith(
      "pw123456",
      "backend/account-a",
    );
    expect(loginMocks.login).not.toHaveBeenCalled();
    expect(loginMocks.beginMobileLoginAccountAttempt).not.toHaveBeenCalled();
  });

  it("hydrates account preferences after first login before navigating", async () => {
    const preferencesSync = deferred<void>();
    loginMocks.syncMobilePreferencesOnce.mockReturnValueOnce(
      preferencesSync.promise,
    );

    renderWithProviders(<LoginScreen />);
    chooseEmail();
    fireEvent.changeText(
      screen.getByPlaceholderText("name@example.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "pw123456");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(loginMocks.syncMobilePreferencesOnce).toHaveBeenCalledTimes(1);
    });
    expect(loginMocks.replace).not.toHaveBeenCalled();

    preferencesSync.resolve();
    await waitFor(() => {
      expect(loginMocks.replace).toHaveBeenCalledWith("/nav");
    });
  });

  it("prefills the dev account and signs in to the Expo backend for Maestro", async () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    loginMocks.searchParams = { maestroLogin: "dev-admin" };

    renderWithProviders(<LoginScreen forcedMode="add-account" />);
    chooseEmail();

    await waitFor(() => {
      expect(screen.getByDisplayValue("admin@test.com")).toBeTruthy();
    });
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(loginMocks.login).toHaveBeenCalledWith(
        "admin@test.com",
        "111admin@test.com",
      );
    });
    expect(loginMocks.beginMobileLoginAccountAttempt).toHaveBeenCalledWith({
      backendBaseUrl: "http://127.0.0.1:8000",
      email: "admin@test.com",
    });
  });

  it("shows a failed-login message and rolls back the account attempt", async () => {
    loginMocks.login.mockRejectedValueOnce(new Error("Invalid credentials"));

    renderWithProviders(<LoginScreen />);
    chooseEmail();
    fireEvent.changeText(
      screen.getByPlaceholderText("name@example.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "wrongpass");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(screen.getByText("Email or password is incorrect.")).toBeTruthy();
    });
    expect(loginMocks.rollbackMobileLoginAccountAttempt).toHaveBeenCalledWith(
      loginAttempt,
    );
    expect(loginMocks.replace).not.toHaveBeenCalled();
  });

  it("shows a pending state while login is in progress", async () => {
    const loginRequest = deferred<void>();
    loginMocks.login.mockReturnValueOnce(loginRequest.promise);

    renderWithProviders(<LoginScreen />);
    chooseEmail();
    fireEvent.changeText(
      screen.getByPlaceholderText("name@example.com"),
      "reader@test.com",
    );
    fireEvent.changeText(screen.getByLabelText("Password"), "pw123456");
    fireEvent.press(screen.getByTestId("login-submit-button"));

    await waitFor(() => {
      expect(
        screen.getByTestId("login-submit-button").props.accessibilityState,
      ).toMatchObject({ busy: true, disabled: true });
    });
    expect(loginMocks.login).toHaveBeenCalledTimes(1);

    loginRequest.resolve();
    await waitFor(() => {
      expect(loginMocks.replace).toHaveBeenCalledWith("/nav");
    });
  });

  const savedReader = {
    id: "acct-b",
    email: "reader@test.com",
    backendBaseUrl: "https://reader.example.com",
  };

  it("opens a signed-out saved account on its own server without reusing a password", async () => {
    loginMocks.signedInUser = null;
    loginMocks.readMobileAccountRegistry.mockResolvedValue({
      activeAccountId: savedReader.id,
      accounts: [savedReader],
      tokensByAccountId: {},
    });
    renderWithProviders(<LoginScreen />);
    chooseEmail();
    fireEvent.changeText(screen.getByLabelText("Password"), "previous-draft");
    fireEvent.press(screen.getByLabelText(/Open sign-in options/));
    const row = await screen.findByTestId("login-saved-account-row-acct-b");
    expect(screen.queryByText("Current")).toBeNull();
    expect(screen.getByText("Signed out")).toBeTruthy();
    expect(row.props.accessibilityLabel).toContain("Signed out");
    fireEvent.press(row);
    await waitFor(() =>
      expect(screen.queryByText("Saved Accounts")).toBeNull(),
    );
    expect(loginMocks.activateMobileAccountById).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Email address").props.value).toBe(
      savedReader.email,
    );
    expect(screen.getByLabelText("Password").props.value).toBe("");
    expect(screen.getByText("reader.example.com")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Password"), "new-draft");
    fireEvent.press(screen.getByTestId("login-submit-button"));
    await waitFor(() =>
      expect(loginMocks.beginMobileLoginAccountAttempt).toHaveBeenCalledWith({
        email: savedReader.email,
        backendBaseUrl: savedReader.backendBaseUrl,
      }),
    );
  });

  it("opens email sign-in from welcome when refreshing a saved session returns no user", async () => {
    loginMocks.signedInUser = null;
    const registry = {
      activeAccountId: null,
      accounts: [savedReader],
      tokensByAccountId: {
        [savedReader.id]: {
          accessToken: "stale",
          refreshToken: "expired",
          tokenExpiry: 1,
        },
      },
    };
    loginMocks.readMobileAccountRegistry
      .mockResolvedValueOnce(registry)
      .mockResolvedValue({
        activeAccountId: savedReader.id,
        accounts: [savedReader],
        tokensByAccountId: {},
      });
    loginMocks.activateMobileAccountById.mockResolvedValue({
      ...registry,
      activeAccountId: savedReader.id,
    });
    renderWithProviders(<LoginScreen />);
    fireEvent.press(screen.getByLabelText(/Open sign-in options/));
    fireEvent.press(await screen.findByLabelText(/Use reader@test.com/));
    expect((await screen.findByLabelText("Email address")).props.value).toBe(
      savedReader.email,
    );
    expect(
      screen.queryByText(/This saved session could not be used/),
    ).toBeNull();
    expect(loginMocks.refreshUser).toHaveBeenCalledOnce();
    expect(loginMocks.replace).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText(/Open sign-in options/));
    expect(await screen.findByText("Signed out")).toBeTruthy();
  });

  it("uses sign-in again for an expired session with retained local access", async () => {
    const episode = vi
      .spyOn(authService, "getReauthenticationEpisode")
      .mockReturnValue(1);
    try {
      loginMocks.readMobileAccountRegistry.mockResolvedValue({
        activeAccountId: null,
        accounts: [savedReader],
        tokensByAccountId: {
          [savedReader.id]: { accessToken: "stale", tokenExpiry: 1 },
        },
      });
      renderWithProviders(<LoginScreen />);
      fireEvent.press(screen.getByLabelText(/Open sign-in options/));
      fireEvent.press(await screen.findByLabelText(/Use reader@test.com/));
      await waitFor(() =>
        expect(loginMocks.replace).toHaveBeenCalledWith(
          expect.stringContaining("/auth/login?mode=reauthenticate"),
        ),
      );
    } finally {
      episode.mockRestore();
    }
  });

  it("shows saved accounts in advanced options and switches to one", async () => {
    loginMocks.readMobileAccountRegistry.mockResolvedValue({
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

    renderWithProviders(<LoginScreen />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Open sign-in options/)).toBeTruthy();
    });
    expect(screen.queryByText("Saved Accounts")).toBeNull();
    expect(screen.queryByText("active@test.com")).toBeNull();
    expect(screen.queryByText("reader@test.com")).toBeNull();

    fireEvent.press(screen.getByLabelText(/Open sign-in options/));

    expect(await screen.findByText("Saved Accounts")).toBeTruthy();
    expect(await screen.findByText("active@test.com")).toBeTruthy();
    expect(screen.getByText("reader@test.com")).toBeTruthy();

    fireEvent.press(screen.getByLabelText(/Use reader@test.com/));

    await waitFor(() => {
      expect(loginMocks.activateMobileAccountById).toHaveBeenCalledWith(
        "acct-b",
      );
    });
    expect(loginMocks.refreshUser).toHaveBeenCalled();
    expect(loginMocks.replace).toHaveBeenCalledWith("/(tabs)/nav");
  });
});
