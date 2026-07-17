import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type PodcastPlaybackError, usePodcastStore } from "@lumoralingo/store";

jest.mock("../../services/AudioService", () => ({
  audioService: {
    resume: jest.fn(),
  },
}));

jest.mock("./PodcastPlaybackErrorDialog", () => {
  const { Pressable, Text, View } = jest.requireActual("react-native");

  return {
    PodcastPlaybackErrorDialog: ({
      visible,
      title,
      message,
      canRetry,
      onDismiss,
      onRetry,
    }: {
      visible: boolean;
      title: string;
      message: string;
      canRetry: boolean;
      onDismiss: () => void;
      onRetry: () => void;
    }) =>
      visible ? (
        <View accessibilityRole="alert">
          <Text>{title}</Text>
          <Text>{message}</Text>
          {canRetry ? (
            <Pressable accessibilityRole="button" onPress={onRetry}>
              <Text>Retry</Text>
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" onPress={onDismiss}>
            <Text>{canRetry ? "Not now" : "OK"}</Text>
          </Pressable>
        </View>
      ) : null,
  };
});

import { audioService } from "../../services/AudioService";
import { PodcastPlaybackErrorAlert } from "./PodcastPlaybackErrorAlert";

const mockResume = jest.mocked(audioService.resume);

const recoverableError: PodcastPlaybackError = {
  category: "network_timeout",
  recoverable: true,
  positionMillis: 37_500,
  mediaId: "42",
};

const originalCurrentStateDescriptor = Object.getOwnPropertyDescriptor(
  AppState,
  "currentState",
);

describe("PodcastPlaybackErrorAlert", () => {
  let currentAppState: AppStateStatus;
  let appStateListener: ((state: AppStateStatus) => void) | null;

  beforeEach(() => {
    currentAppState = "active";
    appStateListener = null;
    mockResume.mockReset();
    act(() => usePodcastStore.getState().reset());

    Object.defineProperty(AppState, "currentState", {
      configurable: true,
      get: () => currentAppState,
    });
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_eventType, listener) => {
        appStateListener = listener;
        return { remove: jest.fn() };
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    if (originalCurrentStateDescriptor) {
      Object.defineProperty(
        AppState,
        "currentState",
        originalCurrentStateDescriptor,
      );
    }
  });

  const emitAppState = (nextState: AppStateStatus) => {
    currentAppState = nextState;
    act(() => appStateListener?.(nextState));
  };

  it("shows a recoverable playback error immediately in the foreground", () => {
    render(<PodcastPlaybackErrorAlert />);

    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));

    expect(screen.getByText("Playback interrupted")).toBeTruthy();
    expect(
      screen.getByText("Connection interrupted. Your place is saved."),
    ).toBeTruthy();
    expect(screen.getByText("Retry")).toBeTruthy();
  });

  it("waits until foreground before showing an error raised in background", () => {
    currentAppState = "background";
    render(<PodcastPlaybackErrorAlert />);

    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));
    expect(screen.queryByText("Playback interrupted")).toBeNull();

    emitAppState("active");

    expect(screen.getByText("Playback interrupted")).toBeTruthy();
  });

  it("does not present the same failure again after dismissal", () => {
    render(<PodcastPlaybackErrorAlert />);
    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));

    fireEvent.press(screen.getByText("Not now"));
    expect(screen.queryByText("Playback interrupted")).toBeNull();

    emitAppState("background");
    emitAppState("active");

    expect(screen.queryByText("Playback interrupted")).toBeNull();
  });

  it("retries recoverable playback from the native dialog", () => {
    render(<PodcastPlaybackErrorAlert />);
    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));

    fireEvent.press(screen.getByText("Retry"));

    expect(mockResume).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Playback interrupted")).toBeNull();
  });

  it("does not offer retry for an unrecoverable source error", () => {
    render(<PodcastPlaybackErrorAlert />);
    act(() =>
      usePodcastStore.getState().setPlaybackError({
        category: "source",
        recoverable: false,
        positionMillis: 37_500,
        mediaId: "42",
      }),
    );

    expect(screen.getByText("Unable to play this audio")).toBeTruthy();
    expect(screen.getByText("This audio source is unavailable.")).toBeTruthy();
    expect(screen.queryByText("Retry")).toBeNull();
    expect(screen.getByText("OK")).toBeTruthy();
  });
});
