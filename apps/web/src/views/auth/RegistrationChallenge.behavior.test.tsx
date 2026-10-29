import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  REGISTRATION_CHALLENGE_MESSAGE,
  type RegistrationStatus,
} from "@lumoralingo/api";
import { RegistrationChallenge } from "./RegistrationChallenge";

const settings: RegistrationStatus = {
  registration_allowed: true,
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

describe("registration frame", () => {
  it("rejects foreign senders and stale messages, then accepts the current proof", () => {
    const onToken = vi.fn();
    render(
      <RegistrationChallenge
        settings={settings}
        attempt={0}
        onToken={onToken}
      />,
    );
    const frame = screen.getByTitle("Security check") as HTMLIFrameElement;
    send(frame, {}, "https://attacker.example");
    send(frame, {}, "https://app.example", window);
    send(frame, { requestId: "old-attempt" });
    expect(onToken).not.toHaveBeenCalledWith("proof");
    send(frame);
    expect(onToken).toHaveBeenLastCalledWith("proof");
    send(frame, { status: "expired" });
    expect(onToken).toHaveBeenLastCalledWith(null);
  });
  it("discards the proof and creates a new widget document on retry and submission completion", async () => {
    const user = userEvent.setup();
    const onToken = vi.fn();
    const view = render(
      <RegistrationChallenge
        settings={settings}
        attempt={0}
        onToken={onToken}
      />,
    );
    const original = screen.getByTitle("Security check") as HTMLIFrameElement;
    send(original);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const retry = screen.getByTitle("Security check") as HTMLIFrameElement;
    expect(retry.src).not.toBe(original.src);
    expect(onToken).toHaveBeenLastCalledWith(null);
    send(retry);
    view.rerender(
      <RegistrationChallenge
        settings={settings}
        attempt={1}
        onToken={onToken}
      />,
    );
    expect(
      (screen.getByTitle("Security check") as HTMLIFrameElement).src,
    ).not.toBe(retry.src);
    expect(onToken).toHaveBeenLastCalledWith(null);
  });
});
