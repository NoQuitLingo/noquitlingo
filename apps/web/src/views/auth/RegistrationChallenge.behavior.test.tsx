import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REGISTRATION_CHALLENGE_MESSAGE,
  authService,
  TURNSTILE_LAYOUT_MESSAGE,
  type RegistrationStatus,
} from "@noquitlingo/api";
import { RegistrationChallenge } from "./RegistrationChallenge";

const settings: RegistrationStatus = {
  registration_allowed: true,
  retry_after_seconds: 0,
  email_verification_required: true,
  message: "Registration is open",
  turnstile_required: true,
  turnstile_site_key: "public-key",
  challenge_page_url: "https://app.example/auth/bot-check",
};
function send(
  frame: HTMLIFrameElement,
  overrides: Record<string, unknown> = {},
  origin = "https://app.example",
  source = frame.contentWindow,
) {
  const requestId = new URLSearchParams(new URL(frame.src).hash.slice(1)).get(
    "request_id",
  );
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin,
        source,
        data: {
          type: REGISTRATION_CHALLENGE_MESSAGE,
          requestId,
          status: "token",
          token: "proof",
          ...overrides,
        },
      }),
    ),
  );
}

beforeEach(() => {
  vi.spyOn(authService, "getSecurityRetry").mockResolvedValue({
    retry_after_seconds: 0,
  });
  vi.spyOn(authService, "reportSecurityFailure").mockResolvedValue({
    retry_after_seconds: 60,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("registration frame", () => {
  it.each([
    { width: 300, size: "normal", height: "65px" },
    { width: 299, size: "compact", height: "140px" },
  ])(
    "keeps the $size slot height from loading through widget render",
    async ({ width, size, height }) => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
        width,
      );
      const status = Promise.withResolvers<{ retry_after_seconds: number }>();
      vi.mocked(authService.getSecurityRetry).mockReturnValue(status.promise);
      render(
        <RegistrationChallenge
          settings={settings}
          attempt={0}
          onToken={vi.fn()}
        />,
      );
      expect(screen.getByRole("status")).toHaveStyle({ height });
      expect(screen.queryByTitle("Security check")).not.toBeInTheDocument();

      await act(async () => status.resolve({ retry_after_seconds: 0 }));
      const frame = screen.getByTitle("Security check") as HTMLIFrameElement;
      expect(frame).toHaveStyle({ height });
      send(frame, { type: TURNSTILE_LAYOUT_MESSAGE, size });
      expect(frame).toHaveStyle({ height });
    },
  );

  it("rejects foreign senders and stale messages, then accepts the current proof", async () => {
    const onToken = vi.fn();
    render(
      <RegistrationChallenge
        settings={settings}
        attempt={0}
        onToken={onToken}
      />,
    );
    const frame = (await screen.findByTitle(
      "Security check",
    )) as HTMLIFrameElement;
    send(frame, {}, "https://attacker.example");
    send(frame, {}, "https://app.example", window);
    send(frame, { requestId: "old-attempt" });
    expect(onToken).not.toHaveBeenCalledWith("proof");
    send(frame);
    expect(onToken).toHaveBeenLastCalledWith("proof");
    send(frame, { status: "expired" });
    expect(onToken).toHaveBeenLastCalledWith(null);
  });
  it("fits only a layout reported by the current frame and retires the prior proof", async () => {
    const onToken = vi.fn();
    render(
      <RegistrationChallenge
        settings={settings}
        attempt={0}
        onToken={onToken}
      />,
    );
    const frame = (await screen.findByTitle(
      "Security check",
    )) as HTMLIFrameElement;
    const normal = { type: TURNSTILE_LAYOUT_MESSAGE, size: "normal" };
    send(frame);
    send(frame, { ...normal, requestId: "stale" });
    send(frame, normal, "https://unrelated.example");
    send(frame, { ...normal, size: "unexpected" });
    expect(frame).toHaveStyle({ height: "140px" });
    expect(onToken).toHaveBeenLastCalledWith("proof");
    send(frame, normal);
    expect(frame).toHaveStyle({ height: "65px" });
    expect(onToken).toHaveBeenLastCalledWith(null);
  });
  it("shows the signup wait without a security error when only signup is paused", async () => {
    await act(async () => {
      render(
        <RegistrationChallenge
          settings={settings}
          attempt={0}
          pauseSeconds={23}
          onToken={vi.fn()}
        />,
      );
    });
    expect(screen.getByText("Try again in 23s.")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
  it("discards the proof and creates a new widget document on retry and submission completion", async () => {
    const onToken = vi.fn();
    const view = render(
      <RegistrationChallenge
        settings={settings}
        attempt={0}
        onToken={onToken}
      />,
    );
    const original = (await screen.findByTitle(
      "Security check",
    )) as HTMLIFrameElement;
    send(original);
    vi.useFakeTimers();
    await act(async () => {
      send(original, { status: "error" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(37_000);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /^The security check failed\.$/,
    );
    expect(
      screen.getByRole("timer", { name: "Try again in 23s." }),
    ).toHaveTextContent(/^23s$/);
    expect(screen.queryByText(/^Try again/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(23_000);
    });
    expect(screen.queryByRole("timer")).not.toBeInTheDocument();
    const retryButton = screen.getByRole("button", {
      name: "Retry security check",
    });
    expect(retryButton).toBeEnabled();
    expect(retryButton).toHaveTextContent(/^$/);
    await act(async () => {
      fireEvent.click(retryButton);
    });
    const retry = screen.getByTitle("Security check") as HTMLIFrameElement;
    expect(retry.src).not.toBe(original.src);
    expect(onToken).toHaveBeenLastCalledWith(null);
    send(retry);
    await act(async () => {
      view.rerender(
        <RegistrationChallenge
          settings={settings}
          attempt={1}
          onToken={onToken}
        />,
      );
    });
    expect(
      (screen.getByTitle("Security check") as HTMLIFrameElement).src,
    ).not.toBe(retry.src);
    expect(onToken).toHaveBeenLastCalledWith(null);
  });
});
