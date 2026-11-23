import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REGISTRATION_CHALLENGE_MESSAGE } from "@lumoralingo/api";
import TurnstileChallengePage from "./TurnstileChallengePage";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("hosted Turnstile document", () => {
  it("renders the registration action and returns only its correlated proof to native", async () => {
    const renderWidget = vi.fn<
      (container: HTMLElement, options: Record<string, unknown>) => string
    >(() => "widget-1");
    const reset = vi.fn();
    const remove = vi.fn();
    const postMessage = vi.fn();
    vi.stubGlobal("turnstile", { render: renderWidget, reset, remove });
    vi.stubGlobal("ReactNativeWebView", { postMessage });
    window.history.replaceState(
      null,
      "",
      "/auth/bot-check#sitekey=public-key&request_id=attempt-1",
    );
    const view = render(<TurnstileChallengePage />);
    await waitFor(() => expect(renderWidget).toHaveBeenCalled());
    const options = renderWidget.mock.calls[0][1] as Record<string, unknown>;
    expect(options).toMatchObject({
      sitekey: "public-key",
      action: "registration",
      size: "compact",
    });
    act(() => (options.callback as (token: string) => void)("one-time-proof"));
    expect(JSON.parse(postMessage.mock.calls[0][0])).toEqual({
      type: REGISTRATION_CHALLENGE_MESSAGE,
      requestId: "attempt-1",
      status: "token",
      token: "one-time-proof",
    });
    act(() => (options["expired-callback"] as () => void)());
    expect(JSON.parse(postMessage.mock.calls.at(-1)![0])).toMatchObject({
      status: "expired",
    });
    view.unmount();
    expect(reset).toHaveBeenCalledWith("widget-1");
    expect(remove).toHaveBeenCalledWith("widget-1");
  });
});
