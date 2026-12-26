import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import {
  REGISTRATION_CHALLENGE_MESSAGE,
  TURNSTILE_LAYOUT_MESSAGE,
  authService,
  type RegistrationStatus,
} from "@noquitlingo/api";
import { RegistrationChallenge } from "./RegistrationChallenge";

jest.mock("react-native-webview", () => {
  const { View } = require("react-native");
  return {
    WebView: (props: Record<string, unknown>) => (
      <View {...props} testID="registration-challenge-webview" />
    ),
  };
});
const settings: RegistrationStatus = {
  registration_allowed: true,
  retry_after_seconds: 0,
  email_verification_required: true,
  message: "Registration is open",
  turnstile_required: true,
  turnstile_site_key: "public-key",
  challenge_page_url: "https://app.example/auth/bot-check",
};

beforeEach(() => {
  jest
    .spyOn(authService, "getSecurityRetry")
    .mockResolvedValue({ retry_after_seconds: 0 });
  jest
    .spyOn(authService, "reportSecurityFailure")
    .mockResolvedValue({ retry_after_seconds: 60 });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const slot = () => screen.getByTestId("registration-challenge-slot");
const height = () => StyleSheet.flatten(slot().props.style).height;
const measure = (width: number) =>
  fireEvent(slot(), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width, height: height() } },
  });

it("reserves the fitting height before the widget loads and keeps its bridge scoped", async () => {
  jest.useFakeTimers();
  const onToken = jest.fn();
  await render(
    <RegistrationChallenge settings={settings} attempt={0} onToken={onToken} />,
  );
  expect(screen.queryByTestId("registration-challenge-webview")).toBeNull();
  await measure(300);
  const view = await screen.findByTestId("registration-challenge-webview");
  const url = view.props.source.uri as string;
  const requestId = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "request_id",
  );
  const send = (payload: object, source = url) =>
    fireEvent(view, "message", {
      nativeEvent: {
        url: source,
        data: JSON.stringify({ requestId, ...payload }),
      },
    });
  const normal = { type: TURNSTILE_LAYOUT_MESSAGE, size: "normal" };
  const compact = { type: TURNSTILE_LAYOUT_MESSAGE, size: "compact" };

  expect(height()).toBe(65);
  await send({
    type: REGISTRATION_CHALLENGE_MESSAGE,
    status: "token",
    token: "proof",
  });
  await send({ ...compact, requestId: "old-attempt" });
  await send(compact, "https://unrelated.example/auth/bot-check");
  expect(height()).toBe(65);
  expect(onToken).toHaveBeenLastCalledWith("proof");

  // Android can report only the sender's origin.
  await send(normal, "https://app.example");
  expect(height()).toBe(65);
  expect(onToken).toHaveBeenLastCalledWith(null);

  await measure(299);
  expect(height()).toBe(140);
  await send(compact);
  expect(height()).toBe(140);
  await act(async () => {
    jest.advanceTimersByTime(30_000);
  });
  await send({ type: REGISTRATION_CHALLENGE_MESSAGE, status: "expired" });
  expect(onToken).toHaveBeenLastCalledWith(null);
  expect(authService.reportSecurityFailure).not.toHaveBeenCalled();
  await send({
    type: REGISTRATION_CHALLENGE_MESSAGE,
    status: "token",
    token: "renewed",
  });
  expect(onToken).toHaveBeenLastCalledWith("renewed");
});

it("shows an existing wait without accusing the user of a failed check", async () => {
  jest.useFakeTimers();
  jest.mocked(authService.getSecurityRetry).mockResolvedValueOnce({
    retry_after_seconds: 8,
  });
  await render(
    <RegistrationChallenge
      settings={settings}
      attempt={0}
      onToken={jest.fn()}
      onCancelSend={jest.fn()}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Try again in 8s." }),
  ).toBeDisabled();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByTestId("registration-challenge-webview")).toBeNull();
  await act(async () => jest.advanceTimersByTimeAsync(8_000));
  await fireEvent.press(
    screen.getByRole("button", { name: "Retry security check" }),
  );
  await measure(320);
  expect(
    await screen.findByTestId("registration-challenge-webview"),
  ).toBeTruthy();
  expect(authService.reportSecurityFailure).not.toHaveBeenCalled();
});

it("uses the first Send tap to recheck a wait that expired while hidden", async () => {
  jest.useFakeTimers();
  jest.mocked(authService.getSecurityRetry).mockResolvedValueOnce({
    retry_after_seconds: 8,
  });
  const props = {
    settings,
    attempt: 0,
    onToken: jest.fn(),
    onCancelSend: jest.fn(),
  };
  const view = render(<RegistrationChallenge {...props} preflightOnly />);
  await act(async () => jest.advanceTimersByTimeAsync(0));
  // A suspended app resumes after the deadline, before timers run.
  jest.setSystemTime(Date.now() + 9_000);
  expect(authService.getSecurityRetry).toHaveBeenCalledTimes(1);
  await view.rerender(<RegistrationChallenge {...props} />);
  await screen.findByTestId("registration-challenge-slot");
  expect(authService.getSecurityRetry).toHaveBeenCalledTimes(2);
  await measure(320);
  expect(
    await screen.findByTestId("registration-challenge-webview"),
  ).toBeTruthy();
});

it("retries an Android connection error once, before the widget opens", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const onToken = jest.fn();
  await render(
    <RegistrationChallenge
      settings={settings}
      attempt={0}
      onToken={onToken}
      onCancelSend={jest.fn()}
    />,
  );
  await measure(320);
  const first = await screen.findByTestId("registration-challenge-webview");
  const initialUrl = first.props.source.uri;
  const timeout = { nativeEvent: { code: -8 } };
  await fireEvent(first, "error", timeout);
  const next = await screen.findByTestId("registration-challenge-webview");
  expect(next.props.source.uri).not.toBe(initialUrl);
  expect(authService.reportSecurityFailure).not.toHaveBeenCalled();
  await fireEvent(next, "error", timeout);
  expect(authService.reportSecurityFailure).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("registration-challenge-webview")).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(onToken).not.toHaveBeenCalledWith(expect.any(String));
});

it("bounds a stalled resend but still lets the user return to their code", async () => {
  jest.useFakeTimers();
  const cancel = jest.fn();
  await render(
    <RegistrationChallenge
      settings={settings}
      attempt={0}
      onToken={jest.fn()}
      onCancelSend={cancel}
      resending
    />,
  );
  await measure(320);
  await screen.findByTestId("registration-challenge-webview");
  await act(async () => {
    jest.advanceTimersByTime(25_000);
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Can’t load the security check. No code sent.",
  );
  expect(authService.reportSecurityFailure).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("registration-challenge-webview")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledTimes(1);
});

it.each(["ios", "android"] as const)(
  "allows only existing about:srcdoc subframes on %s",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    render(
      <RegistrationChallenge
        settings={settings}
        attempt={0}
        onToken={jest.fn()}
      />,
    );
    await measure(342);
    const { originWhitelist, onOpenWindow, onShouldStartLoadWithRequest } = (
      await screen.findByTestId("registration-challenge-webview")
    ).props;
    // The real iOS Fabric event has no hasTargetFrame property.
    const child = { url: "about:srcdoc", isTopFrame: false };
    expect(originWhitelist).toContain(child.url);
    if (platform === "ios") expect(onOpenWindow).toEqual(expect.any(Function));
    else expect(onOpenWindow).toBeUndefined();
    expect(onShouldStartLoadWithRequest(child)).toBe(platform === "ios");
    expect(onShouldStartLoadWithRequest({ ...child, isTopFrame: true })).toBe(
      false,
    );
    expect(
      onShouldStartLoadWithRequest({ ...child, hasTargetFrame: false }),
    ).toBe(false);
    expect(
      onShouldStartLoadWithRequest({ ...child, hasTargetFrame: true }),
    ).toBe(true);
  },
);

it("accepts only the intended native challenge page and refreshes its instance on retry", async () => {
  const onToken = jest.fn();
  render(
    <RegistrationChallenge settings={settings} attempt={0} onToken={onToken} />,
  );
  await measure(342);
  const view = await screen.findByTestId("registration-challenge-webview");
  const url = view.props.source.uri as string;
  const staleReceive = view.props.onMessage;
  const requestId = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "request_id",
  );
  const data = JSON.stringify({
    type: REGISTRATION_CHALLENGE_MESSAGE,
    requestId,
    status: "token",
    token: "proof",
  });
  fireEvent(view, "message", {
    nativeEvent: { url: "https://attacker.example/auth/bot-check", data },
  });
  expect(onToken).not.toHaveBeenCalledWith("proof");
  fireEvent(view, "message", { nativeEvent: { url, data } });
  expect(onToken).toHaveBeenLastCalledWith("proof");
  onToken.mockClear();
  fireEvent(view, "message", {
    nativeEvent: { url: "https://app.example", data },
  });
  expect(onToken).toHaveBeenLastCalledWith("proof");
  jest.useFakeTimers();
  await fireEvent(view, "error");
  expect(height()).toBe(0);
  expect(screen.getByRole("alert")).toHaveTextContent(
    /^The security check failed\.$/,
  );
  await act(async () => {
    jest.advanceTimersByTime(37_000);
  });
  expect(screen.getByLabelText("Try again in 23s.")).toHaveTextContent("23s");
  expect(screen.queryByText(/^Try again/)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  await act(async () => {
    jest.advanceTimersByTime(23_000);
  });
  expect(screen.queryByText("23s")).toBeNull();
  await fireEvent.press(
    screen.getByRole("button", { name: "Retry security check" }),
  );
  expect(onToken).toHaveBeenLastCalledWith(null);
  const next = await screen.findByTestId("registration-challenge-webview");
  expect(next.props.source.uri).not.toBe(url);
  await act(async () => staleReceive({ nativeEvent: { url, data } }));
  expect(onToken).toHaveBeenLastCalledWith(null);
  fireEvent(next, "message", { nativeEvent: { url, data } });
  expect(onToken).toHaveBeenLastCalledWith(null);
});
