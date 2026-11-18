import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react-native";

import { setupUser } from "../../test/renderWithProviders";
import {
  initializeMobileI18n,
  resetMobileI18nForTests,
} from "../../i18n/mobileI18n";
import {
  PodcastPlaybackInterrupted,
  PodcastTranscriptionUnavailableDark,
} from "./NativeDialog.stories";
import { PodcastDownloadFailure } from "./NativeNotice.stories";

// Exercise the production Android dialog adapter; replace only the native view
// transport. These assertions establish fixture lifecycle, not device rendering.
jest.mock("../../components/ui/NativeDialogRenderer", () =>
  jest.requireActual("../../components/ui/NativeDialogRenderer.android"),
);
jest.mock("@expo/ui", () => ({ Host: require("react-native").View }));
jest.mock("@expo/ui/jetpack-compose", () => {
  const { View, Text, Pressable } = require("react-native");
  const AlertDialog = Object.assign(
    ({ children }: { children: React.ReactNode }) => (
      <View accessibilityRole="alert">{children}</View>
    ),
    { Title: View, Text: View, ConfirmButton: View, DismissButton: View },
  );
  return {
    AlertDialog,
    Text,
    TextButton: ({
      children,
      onClick,
    }: {
      children: React.ReactNode;
      onClick: () => void;
    }) => (
      <Pressable accessibilityRole="button" onPress={onClick}>
        {children}
      </Pressable>
    ),
  };
});

beforeAll(async () => {
  await initializeMobileI18n({
    preferredLanguages: ["en-US"],
    storage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    layoutDirectionManager: {
      isRTL: false,
      allowRTL: () => {},
      forceRTL: () => {},
    },
  });
});

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
});
afterAll(() => resetMobileI18nForTests());

describe("Native feedback review fixtures", () => {
  it("keeps notices stable, removes the dismissed card, and supports local retry and replay", async () => {
    const user = setupUser();
    render(PodcastDownloadFailure.render());

    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.getByText("Download failed")).toBeOnTheScreen();
    await user.press(screen.getByRole("button", { name: /Download failed/ }));
    expect(screen.queryByTestId("native-notice")).toBeNull();

    await user.press(screen.getByRole("button", { name: "Replay notice" }));
    expect(screen.getByText("Download failed")).toBeOnTheScreen();
    await user.press(
      screen.getByRole("button", { name: "Try download again" }),
    );
    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.queryByText("Download failed")).toBeNull();
    expect(screen.getByText("Download complete")).toBeOnTheScreen();

    await user.press(screen.getByRole("button", { name: /Download complete/ }));
    expect(screen.queryByTestId("native-notice")).toBeNull();
    await user.press(screen.getByRole("button", { name: "Replay notice" }));
    expect(screen.getAllByTestId("native-notice")).toHaveLength(1);
    expect(screen.getByText("Download failed")).toBeOnTheScreen();
  });

  it("unmounts the confirmation on cancel or retry, retains the recovery result, and reopens", async () => {
    const user = setupUser();
    render(PodcastPlaybackInterrupted.render());

    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.getByText("Playback interrupted")).toBeOnTheScreen();
    await user.press(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText("Playback interrupted")).toBeNull();
    expect(screen.queryByTestId("native-notice")).toBeNull();

    await user.press(screen.getByRole("button", { name: "Show dialog" }));
    await user.press(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByText("Playback interrupted")).toBeNull();
    act(() => jest.advanceTimersByTime(120_000));
    expect(screen.getByText("Ready to play")).toBeOnTheScreen();
    await user.press(screen.getByRole("button", { name: /Ready to play/ }));
    expect(screen.queryByTestId("native-notice")).toBeNull();

    await user.press(screen.getByRole("button", { name: "Show dialog" }));
    expect(screen.getByText("Playback interrupted")).toBeOnTheScreen();
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });

  it("unmounts an acknowledged transcription alert and presents it again on request", async () => {
    const user = setupUser();
    render(PodcastTranscriptionUnavailableDark.render());

    expect(screen.getByText("Transcription unavailable")).toBeOnTheScreen();
    await user.press(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByText("Transcription unavailable")).toBeNull();
    await user.press(screen.getByRole("button", { name: "Show dialog" }));
    expect(screen.getAllByText("Transcription unavailable")).toHaveLength(1);
  });
});
