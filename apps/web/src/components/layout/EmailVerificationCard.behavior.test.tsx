import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, RequestTimeoutError, authService } from "@noquitlingo/api";
import { ToastProvider } from "../ui/Toast";
import {
  EmailVerificationCard,
  EmailVerificationStatus,
} from "./EmailVerificationCard";

const verificationStatus = {
  available: true,
  is_verified: false,
  retry_after_seconds: 0,
  verification_retry_after_seconds: 0,
  attempts_remaining: 3,
  code_active: true,
  turnstile_required: false,
};

beforeEach(() => {
  authService.invalidateRuntime();
  authService.setSessionScope("account-a");
  vi.spyOn(authService, "getEmailVerificationStatus").mockResolvedValue(
    verificationStatus,
  );
  vi.spyOn(authService, "sendEmailVerification").mockResolvedValue({
    is_verified: false,
    expires_in: 600,
    retry_after_seconds: 60,
  });
  vi.spyOn(authService, "confirmEmailVerification").mockResolvedValue({
    is_verified: true,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const props = {
  scope: "account-a",
  email: "learner@example.com",
  verified: false,
  onVerified: vi.fn().mockResolvedValue(undefined),
};

async function enterCode() {
  const input = await screen.findByLabelText("Verification code");
  fireEvent.change(input, { target: { value: "012345" } });
  return input;
}

describe("email verification account controls", () => {
  it("opens from the email indicator, retains the draft and resend wait, then disappears on success", async () => {
    vi.mocked(authService.getEmailVerificationStatus).mockResolvedValue({
      ...verificationStatus,
      code_active: false,
      attempts_remaining: 0,
    });
    const refresh = vi.fn().mockResolvedValue(undefined);
    render(<EmailVerificationStatus {...props} onVerified={refresh} />);
    expect(authService.getEmailVerificationStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Verify your email" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send code" }));
    await enterCode();
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Verify your email" }));
    expect(screen.getByLabelText("Verification code")).toHaveValue("012345");
    expect(screen.getByRole("button", { name: /Try again in/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Verify your email" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Email verified")).not.toBeInTheDocument();
  });

  it("uses the dialog send button to recheck unavailable email delivery", async () => {
    const status = { ...verificationStatus, code_active: false };
    vi.mocked(authService.getEmailVerificationStatus)
      .mockResolvedValueOnce({ ...status, available: false })
      .mockResolvedValueOnce(status);
    render(<EmailVerificationStatus {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Verify your email" }));

    const recheck = await screen.findByRole("button", {
      name: "Can’t send code. Check again",
    });
    expect(recheck).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Send code" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByText(/Email verification is temporarily unavailable/),
    ).toBeNull();

    fireEvent.click(recheck);
    expect(
      await screen.findByRole("button", { name: "Send code" }),
    ).toBeEnabled();
    expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(2);
    expect(authService.sendEmailVerification).not.toHaveBeenCalled();
  });

  it("sends a code, confirms it, and refreshes the profile", async () => {
    vi.mocked(authService.getEmailVerificationStatus).mockResolvedValueOnce({
      ...verificationStatus,
      code_active: false,
      attempts_remaining: 0,
    });
    const refresh = vi.fn().mockResolvedValue(undefined);
    render(<EmailVerificationCard {...props} onVerified={refresh} />);
    fireEvent.click(await screen.findByRole("button", { name: "Send code" }));
    expect(
      await screen.findByText(/^Enter the 6-digit code sent to/),
    ).toHaveTextContent("learner@example.com");
    expect(screen.getByRole("button", { name: /Resend code/ })).toBeDisabled();
    await enterCode();
    fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    expect(await screen.findByText("Email verified")).toBeInTheDocument();
    expect(authService.confirmEmailVerification).toHaveBeenCalledWith(
      "012345",
      expect.any(AbortSignal),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "checks status once after a lost reply and proceeds only if verified (%s)",
    async (verified) => {
      const refresh = vi.fn().mockResolvedValue(undefined);
      render(
        <EmailVerificationCard {...props} required onVerified={refresh} />,
      );
      await enterCode();
      vi.mocked(authService.confirmEmailVerification).mockRejectedValueOnce(
        new RequestTimeoutError(),
      );
      vi.mocked(authService.getEmailVerificationStatus).mockResolvedValueOnce({
        ...verificationStatus,
        is_verified: verified,
      });
      fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
      if (verified) {
        expect(await screen.findByText("Email verified")).toBeInTheDocument();
        expect(refresh).toHaveBeenCalledTimes(1);
      } else {
        await waitFor(() =>
          expect(
            screen.getByRole("button", { name: /Verify email 1 min/ }),
          ).toBeDisabled(),
        );
        expect(screen.getByLabelText("Verification code")).toHaveValue(
          "012345",
        );
        expect(refresh).not.toHaveBeenCalled();
      }
      expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(2);
      expect(authService.confirmEmailVerification).toHaveBeenCalledTimes(1);
      expect(authService.sendEmailVerification).not.toHaveBeenCalled();
    },
  );

  it("keeps code input and actionable feedback after an invalid code or delivery failure", async () => {
    vi.mocked(authService.sendEmailVerification).mockRejectedValue(
      new ApiError(503, "private provider details", undefined, {
        code: "auth.email.verification.unavailable",
        params: {},
        retryable: true,
      }),
    );
    vi.mocked(authService.confirmEmailVerification).mockRejectedValue(
      new ApiError(400, "private details", undefined, {
        code: "auth.email.verification.invalid",
        params: {},
        retryable: false,
      }),
    );
    render(
      <ToastProvider>
        <EmailVerificationCard {...props} />
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Resend code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Email verification is temporarily unavailable.",
    );
    const input = await enterCode();
    fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    await waitFor(() =>
      expect(input).toHaveAccessibleDescription(
        /This code is invalid or expired\./,
      ),
    );
    expect(input).toHaveValue("012345");
    expect(screen.queryByText(/private/)).not.toBeInTheDocument();
  });

  it("honors the server cooldown and enables an explicit retry when it ends", async () => {
    vi.mocked(authService.sendEmailVerification).mockRejectedValue(
      new ApiError(429, "rate limited", undefined, {
        code: "auth.email.verification.rate.limited",
        params: { retry_after_seconds: 60 },
        retryable: false,
      }),
    );
    render(<EmailVerificationCard {...props} />);
    const send = await screen.findByRole("button", { name: "Resend code" });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(send);
    });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleName("Resend code 1 min");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(send).toBeEnabled();
  });

  it("keeps wrong-code and resend countdowns independent, including after a new code", async () => {
    vi.mocked(authService.confirmEmailVerification).mockRejectedValueOnce(
      new ApiError(400, "private", undefined, {
        code: "auth.email.verification.invalid",
        params: {
          retry_after_seconds: 60,
          attempts_remaining: 2,
          code_active: true,
        },
        retryable: false,
      }),
    );
    render(<EmailVerificationCard {...props} />);
    await enterCode();
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    });
    expect(
      screen.getByRole("button", { name: "Verify email 1 min" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Resend code" })).toBeEnabled();
    expect(screen.getByLabelText("Verification code")).toHaveValue("012345");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Resend code" }));
    });
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    expect(
      screen.getByRole("button", { name: "Verify email 1 min" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Resend code 1 min" }),
    ).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.getByRole("button", { name: "Verify email" })).toBeEnabled();
    expect(authService.confirmEmailVerification).toHaveBeenCalledTimes(1);
  });

  it("discards a late confirmation across account A → B → A", async () => {
    let finish!: (value: { is_verified: boolean }) => void;
    vi.mocked(authService.confirmEmailVerification).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const refresh = vi.fn().mockResolvedValue(undefined);
    const view = render(
      <EmailVerificationCard {...props} onVerified={refresh} />,
    );
    await enterCode();
    fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    await waitFor(() =>
      expect(authService.confirmEmailVerification).toHaveBeenCalledTimes(1),
    );
    act(() => {
      authService.setSessionScope("account-b");
      view.rerender(
        <EmailVerificationCard
          {...props}
          scope="account-b"
          onVerified={refresh}
        />,
      );
    });
    act(() => {
      authService.setSessionScope("account-a");
      view.rerender(<EmailVerificationCard {...props} onVerified={refresh} />);
    });
    await act(async () => {
      finish({ is_verified: true });
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.queryByText("Email verified")).not.toBeInTheDocument();
  });

  it("accepts an active code even if new codes cannot be sent", async () => {
    vi.mocked(authService.getEmailVerificationStatus).mockResolvedValueOnce({
      ...verificationStatus,
      available: false,
    });
    render(<EmailVerificationCard {...props} required />);
    await enterCode();
    expect(
      screen.queryByRole("button", { name: "Resend code" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Verify email" }));
    expect(await screen.findByText("Email verified")).toBeInTheDocument();
  });

  it("offers a named status check when the page could not load verification", async () => {
    vi.mocked(authService.getEmailVerificationStatus).mockRejectedValueOnce(
      new Error("offline"),
    );
    render(<EmailVerificationCard {...props} required />);
    const recheck = await screen.findByRole("button", {
      name: "Check verification status",
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(recheck);
    expect(
      await screen.findByLabelText("Verification code"),
    ).toBeInTheDocument();
  });

  it("hides disabled mail support and does not request mail metadata for verified accounts", async () => {
    vi.mocked(authService.getEmailVerificationStatus).mockResolvedValue({
      ...verificationStatus,
      available: false,
      code_active: false,
      attempts_remaining: 0,
    });
    const view = render(<EmailVerificationCard {...props} />);
    await waitFor(() =>
      expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(1),
    );
    expect(
      screen.queryByRole("button", { name: "Send code" }),
    ).not.toBeInTheDocument();
    view.rerender(<EmailVerificationCard {...props} verified />);
    expect(screen.getByText("Email verified")).toBeInTheDocument();
    expect(authService.getEmailVerificationStatus).toHaveBeenCalledTimes(1);
  });
});
