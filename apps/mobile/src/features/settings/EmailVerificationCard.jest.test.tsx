import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import {
  ApiError,
  authService,
  REGISTRATION_CHALLENGE_MESSAGE,
} from "@noquitlingo/api";
import {
  EmailVerificationCard,
  EmailVerificationStatus,
} from "./EmailVerificationCard";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("lucide-react-native", () => ({
  CircleAlert: () => null,
  X: () => null,
}));
jest.mock("../../components/ui/NativeBottomSheet", () => ({
  NativeBottomSheet: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock("react-native-webview", () => {
  const { View } = require("react-native");
  return {
    WebView: (props: object) => <View {...props} testID="security-widget" />,
  };
});

beforeEach(() => {
  authService.invalidateRuntime();
  authService.setSessionScope("mobile-account");
  jest.spyOn(authService, "getEmailVerificationStatus").mockResolvedValue({
    available: true,
    is_verified: false,
    retry_after_seconds: 0,
    verification_retry_after_seconds: 0,
    attempts_remaining: 3,
    code_active: true,
    turnstile_required: false,
  });
  jest.spyOn(authService, "sendEmailVerification").mockResolvedValue({
    is_verified: false,
    expires_in: 600,
    retry_after_seconds: 60,
  });
  jest
    .spyOn(authService, "confirmEmailVerification")
    .mockResolvedValue({ is_verified: true });
});
afterEach(() => jest.restoreAllMocks());

it("only sends after a fresh security check, then waits for acceptance before showing code entry", async () => {
  jest.mocked(authService.getEmailVerificationStatus).mockResolvedValue({
    available: true,
    is_verified: false,
    retry_after_seconds: 0,
    verification_retry_after_seconds: 0,
    attempts_remaining: 0,
    code_active: false,
    turnstile_required: true,
    turnstile_site_key: "public-key",
    challenge_page_url: "https://app.example/auth/bot-check",
  });
  const retry = jest
    .spyOn(authService, "getSecurityRetry")
    .mockResolvedValue({ retry_after_seconds: 0 });
  let accept!: () => void;
  jest.mocked(authService.sendEmailVerification).mockImplementation(
    () =>
      new Promise((resolve) => {
        accept = () =>
          resolve({
            is_verified: false,
            expires_in: 600,
            retry_after_seconds: 60,
          });
      }),
  );
  await render(
    <EmailVerificationCard
      scope="mobile-account"
      email="learner@example.com"
      verified={false}
      required
      onVerified={jest.fn()}
    />,
  );
  const send = () => screen.getByRole("button", { name: "Send code" });
  await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId("registration-challenge-slot")).toBeNull();
  await fireEvent.press(send());
  await fireEvent(screen.getByTestId("registration-challenge-slot"), "layout", {
    nativeEvent: { layout: { width: 320 } },
  });
  const proof = () => {
    const view = screen.getByTestId("security-widget");
    const url = view.props.source.uri;
    const requestId = new URLSearchParams(new URL(url).hash.slice(1)).get(
      "request_id",
    );
    const data = JSON.stringify({
      type: REGISTRATION_CHALLENGE_MESSAGE,
      requestId,
      status: "token",
      token: "proof",
    });
    const receive = view.props.onMessage;
    return () => receive({ nativeEvent: { url, data } });
  };
  const cancelled = proof();
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  await fireEvent.press(send());
  await act(async () => cancelled());
  expect(authService.sendEmailVerification).not.toHaveBeenCalled();
  const current = proof();
  await act(async () => {
    current();
    current();
  });
  expect(authService.sendEmailVerification).toHaveBeenCalledTimes(1);
  expect(authService.sendEmailVerification).toHaveBeenCalledWith(
    expect.any(AbortSignal),
    "proof",
  );
  expect(screen.getByRole("button", { name: "Sending code…" })).toBeDisabled();
  expect(screen.queryByLabelText("Verification code")).toBeNull();
  await act(async () => accept());
  expect(screen.getByLabelText("Verification code")).toBeTruthy();
  expect(
    screen.getByText("Enter the six-digit code from your email."),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: /Resend code in/ })).toBeDisabled();
});

it("opens from the email indicator, preserves the draft and wait, and hides after verification", async () => {
  jest.mocked(authService.getEmailVerificationStatus).mockResolvedValue({
    available: true,
    is_verified: false,
    retry_after_seconds: 0,
    verification_retry_after_seconds: 0,
    attempts_remaining: 3,
    code_active: false,
    turnstile_required: false,
  });
  const refresh = jest.fn().mockResolvedValue(undefined);
  await render(
    <EmailVerificationStatus
      scope="mobile-account"
      email="learner@example.com"
      verified={false}
      onVerified={refresh}
    />,
  );
  expect(authService.getEmailVerificationStatus).not.toHaveBeenCalled();
  await fireEvent.press(
    screen.getByRole("button", { name: "Verify your email" }),
  );
  await fireEvent.press(
    await screen.findByRole("button", { name: "Send code" }),
  );
  const input = await screen.findByLabelText("Verification code");
  expect(input.props.autoComplete).toBe("one-time-code");
  await fireEvent.changeText(input, "012345");
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByLabelText("Verification code")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "Verify your email" }),
  );
  expect(screen.getByLabelText("Verification code").props.value).toBe("012345");
  expect(screen.getByRole("button", { name: /Resend code in/ })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(
    screen.queryByRole("button", { name: "Verify your email" }),
  ).toBeNull();
  expect(screen.queryByLabelText("Verification code")).toBeNull();
  expect(screen.queryByText("Email verified")).toBeNull();
});

it("provides accessible native code entry, sends and confirms without leaving Account settings", async () => {
  const refresh = jest.fn().mockResolvedValue(undefined);
  await render(
    <EmailVerificationCard
      scope="mobile-account"
      email="learner@example.com"
      verified={false}
      onVerified={refresh}
    />,
  );
  await fireEvent.press(
    await screen.findByRole("button", { name: "Resend code" }),
  );
  expect(
    await screen.findByRole("button", { name: /Resend code in/ }),
  ).toBeDisabled();
  const input = screen.getByLabelText("Verification code");
  expect(input.props.keyboardType).toBe("number-pad");
  await fireEvent.changeText(input, "012 345");
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  expect(await screen.findByText("Email verified")).toBeTruthy();
  expect(authService.confirmEmailVerification).toHaveBeenCalledWith(
    "012345",
    expect.any(AbortSignal),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("marks a wrong code beside the input and keeps the retry wait while editing", async () => {
  jest.mocked(authService.confirmEmailVerification).mockRejectedValueOnce(
    new ApiError(400, "private", undefined, {
      code: "auth.email.verification.invalid",
      params: {
        attempts_remaining: 2,
        retry_after_seconds: 60,
        code_active: true,
      },
      retryable: false,
    }),
  );
  const refresh = jest.fn();
  await render(
    <EmailVerificationCard
      scope="mobile-account"
      email="learner@example.com"
      required
      verified={false}
      onVerified={refresh}
    />,
  );
  const input = await screen.findByLabelText("Verification code");
  await fireEvent.changeText(input, "012345");
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Incorrect code. Attempts left: 2",
  );
  expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  await fireEvent.changeText(input, "012346");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: /Try again in/ })).toBeDisabled();
});

it("uses the send button to recheck unavailable email delivery", async () => {
  const status = {
    available: false,
    is_verified: false,
    retry_after_seconds: 0,
    verification_retry_after_seconds: 0,
    attempts_remaining: 0,
    code_active: false,
    turnstile_required: false,
  };
  jest
    .mocked(authService.getEmailVerificationStatus)
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, available: true });
  await render(
    <EmailVerificationStatus
      scope="mobile-account"
      email="learner@example.com"
      verified={false}
      onVerified={jest.fn()}
    />,
  );
  await fireEvent.press(
    screen.getByRole("button", { name: "Verify your email" }),
  );
  const recheck = await screen.findByRole("button", {
    name: "Can’t send code. Check again",
  });
  expect(recheck).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(
    screen.queryByText(/Email verification is temporarily unavailable/),
  ).toBeNull();

  await fireEvent.press(recheck);
  expect(
    await screen.findByRole("button", { name: "Send code" }),
  ).toBeEnabled();
  expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(2);
  expect(authService.sendEmailVerification).not.toHaveBeenCalled();
});

it("keeps disabled self-host mail controls out of the native account screen", async () => {
  jest.mocked(authService.getEmailVerificationStatus).mockResolvedValue({
    available: false,
    is_verified: false,
    retry_after_seconds: 0,
    verification_retry_after_seconds: 0,
    attempts_remaining: 3,
    code_active: false,
    turnstile_required: false,
  });
  await render(
    <EmailVerificationCard
      scope="mobile-account"
      email="learner@example.com"
      verified={false}
      onVerified={jest.fn()}
    />,
  );
  await waitFor(() =>
    expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(1),
  );
  expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();
});
