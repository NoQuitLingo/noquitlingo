import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { authService } from "@lumoralingo/api";
import { EmailVerificationCard } from "./EmailVerificationCard";

// Widget bridge behavior is covered by RegistrationChallenge.jest.test.tsx.
jest.mock("../../components/auth/RegistrationChallenge", () => ({
  RegistrationChallenge: () => null,
}));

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
    await screen.findByRole("button", { name: "Send code" }),
  );
  expect(
    await screen.findByText("Check your email for a six-digit code."),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send code" })).toBeDisabled();
  const input = screen.getByLabelText("Verification code");
  expect(input.props.keyboardType).toBe("number-pad");
  await fireEvent.changeText(input, "012345");
  await fireEvent.press(screen.getByRole("button", { name: "Verify email" }));
  expect(await screen.findByText("Email verified")).toBeTruthy();
  expect(authService.confirmEmailVerification).toHaveBeenCalledWith(
    "012345",
    expect.any(AbortSignal),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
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
