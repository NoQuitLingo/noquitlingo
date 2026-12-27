import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { type PodcastPlaybackError, usePodcastStore } from "@noquitlingo/store";

jest.mock("../../services/AudioService", () => ({
  audioService: {
    resume: jest.fn(),
  },
}));

jest.mock("../../components/ui/ConfirmationSheet", () =>
  jest.requireActual("../../components/ui/ConfirmationSheet.tsx"),
);
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);

jest.mock("../../components/ui/NativeDialogRenderer", () => {
  const { Pressable, Text, View } = jest.requireActual("react-native");

  return {
    NativeDialogRenderer: ({ request, visible, onResolve }: any) =>
      visible ? (
        <View accessibilityRole="alert">
          <Text>{request.title}</Text>
          <Text>{request.message}</Text>
          <Pressable accessibilityRole="button" onPress={() => onResolve(true)}>
            <Text>{request.confirmLabel}</Text>
          </Pressable>
          {request.kind === "confirm" ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => onResolve(false)}
            >
              <Text>{request.cancelLabel}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null,
  };
});

import { audioService } from "../../services/AudioService";
import { NativeDialogHost } from "../../components/ui/NativeDialogHost";
import { resetNativeDialogsForTests } from "../../components/ui/nativeDialog";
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
    resetNativeDialogsForTests();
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
    act(() => resetNativeDialogsForTests());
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

  const renderPlaybackError = () =>
    render(
      <>
        <PodcastPlaybackErrorAlert />
        <NativeDialogHost />
      </>,
    );

  it("shows a recoverable playback error immediately in the foreground", () => {
    renderPlaybackError();

    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));

    expect(screen.getByText("Playback interrupted")).toBeTruthy();
    expect(
      screen.getByText("Connection interrupted. Your place is saved."),
    ).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("waits until foreground before showing an error raised in background", () => {
    currentAppState = "background";
    renderPlaybackError();

    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));
    expect(screen.queryByText("Playback interrupted")).toBeNull();

    emitAppState("active");

    expect(screen.getByText("Playback interrupted")).toBeTruthy();
  });

  it("does not present the same failure again after dismissal", () => {
    renderPlaybackError();
    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));

    fireEvent.press(screen.getByText("Not now"));
    expect(screen.queryByText("Playback interrupted")).toBeNull();

    emitAppState("background");
    emitAppState("active");

    expect(screen.queryByText("Playback interrupted")).toBeNull();
  });

  it("retries recoverable playback from the native dialog", async () => {
    renderPlaybackError();
    act(() => usePodcastStore.getState().setPlaybackError(recoverableError));

    fireEvent.press(screen.getByText("Try again"));

    await waitFor(() => expect(mockResume).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Playback interrupted")).toBeNull();
  });

  it("does not offer retry for an unrecoverable source error", () => {
    renderPlaybackError();
    act(() =>
      usePodcastStore.getState().setPlaybackError({
        category: "source",
        recoverable: false,
        positionMillis: 37_500,
        mediaId: "42",
      }),
    );

    expect(screen.getByText("Audio unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        "This episode's audio is unavailable. Refresh the podcast or choose another episode.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Retry")).toBeNull();
    expect(screen.getByText("OK")).toBeTruthy();
  });
});
