import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  REGISTRATION_CHALLENGE_MESSAGE,
  authService,
  type RegistrationStatus,
} from "@lumoralingo/api";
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

it("accepts only the intended native challenge page and refreshes its instance on retry", async () => {
  const onToken = jest.fn();
  render(
    <RegistrationChallenge settings={settings} attempt={0} onToken={onToken} />,
  );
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
  expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(onToken).toHaveBeenLastCalledWith(null);
  const next = await screen.findByTestId("registration-challenge-webview");
  expect(next.props.source.uri).not.toBe(url);
  await act(async () => staleReceive({ nativeEvent: { url, data } }));
  expect(onToken).toHaveBeenLastCalledWith(null);
  fireEvent(next, "message", { nativeEvent: { url, data } });
  expect(onToken).toHaveBeenLastCalledWith(null);
});
