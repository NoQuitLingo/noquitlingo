import React from "react";
import { AppState, type AppStateStatus, View } from "react-native";
import { router, Stack } from "expo-router";
import { renderRouter } from "expo-router/testing-library";
import { message } from "@noquitlingo/i18n";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";

// Exercise the owner through the RN presenter; Expo's Jest views omit native text and actions.
jest.mock("./ConfirmationSheet", () =>
  jest.requireActual("./ConfirmationSheet.tsx"),
);
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);

jest.mock("./NativeDialogRenderer", () => {
  const { Pressable, Text, View } = jest.requireActual("react-native");
  return {
    NativeDialogRenderer: ({ request, visible, onResolve }: any) =>
      visible ? (
        <View accessibilityRole="alert">
          <Text>{request.title}</Text>
          {request.scrollableDetails ? (
            <>
              <Text>{request.scrollableDetails.title}</Text>
              <Text>{request.scrollableDetails.actionLabel}</Text>
            </>
          ) : null}
          {request.iosDetails ? (
            <>
              <Text>{request.iosDetails.content}</Text>
              <Text>{request.iosDetails.closeLabel}</Text>
            </>
          ) : null}
          {request.input ? <Text>{request.input.label}</Text> : null}
          <Pressable
            onPress={() => onResolve(request.input ? "demo-code" : true)}
          >
            <Text>{request.confirmLabel}</Text>
          </Pressable>
          {request.kind !== "alert" ? (
            <Pressable onPress={() => onResolve(false)}>
              <Text>{request.cancelLabel}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null,
  };
});

import { ConfirmationSheet } from "./ConfirmationSheet";
import { NativeDialogHost } from "./NativeDialogHost";
import {
  confirmNativeDialog,
  promptNativeSecret,
  resetNativeDialogsForTests,
  showNativeAlert,
} from "./nativeDialog";

const originalCurrentStateDescriptor = Object.getOwnPropertyDescriptor(
  AppState,
  "currentState",
);

describe("NativeDialogHost", () => {
  let currentAppState: AppStateStatus | null;
  let appStateListener: ((state: AppStateStatus) => void) | null;

  beforeEach(() => {
    currentAppState = "active";
    appStateListener = null;
    resetNativeDialogsForTests();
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

  it("presents native dialogs in an overlay that doesn't occupy screen layout", () => {
    render(<NativeDialogHost />);
    expect(screen.queryByTestId("native-dialog-overlay")).toBeNull();

    act(() => {
      void confirmNativeDialog({
        title: "Remove item?",
        role: "destructive",
        coverUri: "file:///cover.jpg",
        coverFallbackUris: ["file:///fallback.jpg"],
      });
    });

    const overlay = screen.getByTestId("native-dialog-overlay");
    expect(overlay).toHaveStyle({ position: "absolute" });
    expect(screen.getByText("Remove item?")).toBeVisible();
    expect(screen.UNSAFE_getByType(ConfirmationSheet).props).toMatchObject({
      destructive: true,
      cover: { uri: "file:///cover.jpg" },
      coverFallbackUris: ["file:///fallback.jpg"],
    });
  });

  it("localizes the default confirmation label at presentation time", () => {
    render(<NativeDialogHost />);

    act(() => {
      void showNativeAlert({ title: "Default action" });
    });

    expect(screen.getByText("OK")).toBeTruthy();
  });

  it("localizes the action and title of an alert's scrollable details", () => {
    render(<NativeDialogHost />);
    act(() => {
      void showNativeAlert({
        title: "Import subscriptions",
        scrollableDetails: {
          actionLabel: message("podcast:import.viewFailedDetails"),
          title: message("podcast:import.resultsTitle"),
          content: "Last show · Import failed",
        },
      });
    });
    expect(screen.getByText("View failure details")).toBeVisible();
    expect(screen.getByText("Subscription import results")).toBeVisible();
  });

  it("forwards read-only details with a localized default close action", () => {
    render(<NativeDialogHost />);
    act(() => {
      void confirmNativeDialog({
        title: "Read before deciding",
        iosDetails: {
          actionLabel: "See data",
          title: "Example event",
          description: "Example values",
          contentLabel: "Data",
          content: '{"event":"reading_opened"}',
        },
      });
    });
    expect(screen.getByText('{"event":"reading_opened"}')).toBeTruthy();
    expect(screen.getByText("Close")).toBeTruthy();
  });

  it("hands a retained modal's dialogs to the root on push and reclaims them on Back", async () => {
    renderRouter(
      {
        _layout: () => (
          <>
            <Stack screenOptions={{ animation: "none" }} />
            <View testID="root-host">
              <NativeDialogHost />
            </View>
          </>
        ),
        reader: () => (
          <View testID="dictionary-host">
            <NativeDialogHost modal />
          </View>
        ),
        settings: () => <View testID="settings" />,
      },
      { initialUrl: "/reader" },
    );

    const reader = await screen.findByTestId("dictionary-host");
    act(() => router.push("/settings"));
    await screen.findByTestId("settings");
    expect(
      screen.getByTestId("dictionary-host", { includeHiddenElements: true }),
    ).toBe(reader);
    let answer!: Promise<boolean>;
    act(() => {
      answer = confirmNativeDialog({
        title: "Enable explanations?",
        scrollableDetails: {
          title: "Sharing",
          actionLabel: "Privacy details",
          content: "Recipient",
        },
      });
    });
    const root = within(screen.getByTestId("root-host"));
    expect(await root.findByText("Privacy details")).toBeVisible();
    fireEvent.press(root.getByText("Cancel"));
    await expect(answer).resolves.toBe(false);

    act(() => router.back());
    await screen.findByTestId("dictionary-host");
    act(() => {
      void showNativeAlert({ title: "Dictionary options" });
    });
    expect(await within(reader).findByText("Dictionary options")).toBeVisible();
  });

  it("waits for foreground before presenting a queued dialog", () => {
    currentAppState = "background";
    render(<NativeDialogHost />);

    act(() => {
      void showNativeAlert({ title: "Queued while backgrounded" });
    });
    expect(screen.queryByText("Queued while backgrounded")).toBeNull();

    currentAppState = "active";
    act(() => appStateListener?.("active"));
    expect(screen.getByText("Queued while backgrounded")).toBeTruthy();
  });

  it.each([null, "unknown" as const])(
    "presents dialogs while the native app state is still hydrating (%s)",
    (currentState) => {
      currentAppState = currentState;
      render(<NativeDialogHost />);

      act(() => {
        void showNativeAlert({ title: "Ready during startup" });
      });

      expect(screen.getByText("Ready during startup")).toBeTruthy();
    },
  );

  it("localizes secure prompt text and returns the entry from the native renderer", async () => {
    render(<NativeDialogHost />);
    let result!: Promise<string | null>;
    act(() => {
      result = promptNativeSecret({
        title: message("auth:register.title"),
        inputLabel: message("auth:register.invitationLabel"),
        confirmLabel: message("common:actions.continue"),
        maxLength: 64,
      });
    });

    expect(screen.getByText("Enter your invitation code")).toBeVisible();
    expect(screen.getByText("Cancel")).toBeVisible();
    fireEvent.press(screen.getByText("Continue"));
    await expect(result).resolves.toBe("demo-code");
  });

  it("resolves a confirmation and presents the next request", async () => {
    render(<NativeDialogHost />);
    let confirmation!: Promise<boolean>;
    act(() => {
      confirmation = confirmNativeDialog({
        title: "Delete item?",
        confirmLabel: "Delete",
      });
      void showNativeAlert({ title: "Second dialog" });
    });

    fireEvent.press(screen.getByText("Delete"));

    await expect(confirmation).resolves.toBe(true);
    await waitFor(() => {
      expect(screen.getByText("Second dialog")).toBeTruthy();
    });
  });
});
