import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REGISTRATION_CHALLENGE_MESSAGE,
  TURNSTILE_LAYOUT_MESSAGE,
} from "@lumoralingo/api";
import TurnstileChallengePage from "./TurnstileChallengePage";

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("hosted Turnstile document", () => {
  it("announces the fitting native layout and retires callbacks when the widget is replaced", async () => {
    const renderWidget = vi
      .fn<(container: HTMLElement, options: Record<string, unknown>) => string>(
        () => "widget-2",
      )
      .mockReturnValueOnce("widget-1");
    const width = {
      matches: true,
      addEventListener: vi.fn<(type: string, change: () => void) => void>(),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => width),
    );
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
      size: "normal",
    });
    expect(JSON.parse(postMessage.mock.calls[0][0])).toEqual({
      type: TURNSTILE_LAYOUT_MESSAGE,
      requestId: "attempt-1",
      size: "normal",
    });
    act(() => (options.callback as (token: string) => void)("one-time-proof"));
    expect(JSON.parse(postMessage.mock.calls.at(-1)![0])).toEqual({
      type: REGISTRATION_CHALLENGE_MESSAGE,
      requestId: "attempt-1",
      status: "token",
      token: "one-time-proof",
    });
    width.matches = false;
    act(() => width.addEventListener.mock.calls[0][1]());
    expect(remove).toHaveBeenCalledWith("widget-1");
    const resized = renderWidget.mock.calls[1][1];
    expect(resized).toMatchObject({ action: "registration", size: "compact" });
    expect(JSON.parse(postMessage.mock.calls.at(-1)![0])).toEqual({
      type: TURNSTILE_LAYOUT_MESSAGE,
      requestId: "attempt-1",
      size: "compact",
    });
    postMessage.mockClear();
    act(() => (options.callback as (token: string) => void)("retired-proof"));
    expect(postMessage).not.toHaveBeenCalled();
    act(() => (resized["expired-callback"] as () => void)());
    expect(JSON.parse(postMessage.mock.calls[0][0])).toMatchObject({
      status: "expired",
    });
    view.unmount();
    expect(reset).toHaveBeenCalledWith("widget-2");
    expect(remove).toHaveBeenCalledWith("widget-2");
  });
});
