import React from "react";
import { AppState, Platform } from "react-native";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { UsageAnalytics } from "@noquitlingo/shared/telemetry";
import { AnalyticsInvitationHost } from "./AnalyticsInvitationHost";
import { mobileUsageActivity } from "./invitationActivity";
import { mobileAudioOwnership } from "../services/MobileAudioOwnership";
import { NativeDialogHost } from "../components/ui/NativeDialogHost";
import { resetNativeDialogsForTests } from "../components/ui/nativeDialog";

let mockRuntime: UsageAnalytics | null = null;
jest.mock("./usageAnalytics", () => ({
  peekMobileUsageAnalytics: () => mockRuntime,
}));

jest.mock("../components/ui/ConfirmationSheet", () =>
  jest.requireActual("../components/ui/ConfirmationSheet.tsx"),
);
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);

jest.mock("../components/ui/NativeDialogRenderer", () => {
  const React = jest.requireActual("react");
  const { Pressable, Text, View } = jest.requireActual("react-native");
  return {
    NativeDialogRenderer: ({ request, visible, onResolve }: any) => {
      const [details, showDetails] = React.useState(false);
      if (!visible) return null;
      if (details && request.iosDetails) {
        return (
          <View>
            <Text>{request.iosDetails.title}</Text>
            <Text>{request.iosDetails.description}</Text>
            <Text>{request.iosDetails.content}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => showDetails(false)}
            >
              <Text>{request.iosDetails.closeLabel}</Text>
            </Pressable>
          </View>
        );
      }
      return (
        <View accessibilityRole="alert">
          <Text>{request.title}</Text>
          <Text>{request.message}</Text>
          <Pressable accessibilityRole="button" onPress={() => onResolve(true)}>
            <Text>{request.confirmLabel}</Text>
          </Pressable>
          {request.iosDetails ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => showDetails(true)}
            >
              <Text>{request.iosDetails.actionLabel}</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => onResolve(false)}
          >
            <Text>{request.cancelLabel}</Text>
          </Pressable>
        </View>
      );
    },
  };
});
const releases: Array<() => void> = [];
const originalAppState = Object.getOwnPropertyDescriptor(
  AppState,
  "currentState",
);
beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "ios");
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
});
afterEach(() => {
  cleanup();
  releases
    .splice(0)
    .reverse()
    .forEach((release) => release());
  mockRuntime?.leave();
  mockRuntime = null;
  mobileUsageActivity.setVisible(false);
  resetNativeDialogsForTests();
  if (originalAppState)
    Object.defineProperty(AppState, "currentState", originalAppState);
  jest.restoreAllMocks();
});

async function setup() {
  const values = new Map<string, string>();
  const loadAdapter = jest.fn(async () => ({
    createPostHogAdapter: () => ({
      capture: () => true,
      flush: async () => {},
      discard: () => true,
      status: () => ({ active: true, dropped: 0, transportFailures: 0 }),
    }),
  }));
  const runtime = new UsageAnalytics({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    },
    randomUUID: () => "00000000-0000-4000-8000-000000000001",
    loadAdapter,
  });
  mockRuntime = runtime;
  const admission = {
    mode: "cloud" as const,
    backend: "https://service.test",
    account: "a",
    admitted: true,
    platform: "ios" as const,
    isCurrent: () => true,
  };
  const configuration = {
    mode: "cloud" as const,
    backend: admission.backend,
    host: "https://analytics.test",
    token: `phc_${"t".repeat(32)}`,
    environment: "staging" as const,
    release: "test.1",
    recipient: "Test recipient",
    privacyNotice: "https://service.test/privacy",
    syntheticAccountIds: [],
  };
  await runtime.admit(admission, configuration);
  runtime.invitation.observeInterval({
    elapsedMs: 10_800_000,
    foregroundActiveMs: 10_800_000,
    audioPlayingMs: 0,
  });
  releases.push(mobileUsageActivity.bind(runtime.createActiveUse(() => true)));
  mobileUsageActivity.setVisible(true);
  render(
    <>
      <NativeDialogHost />
      <AnalyticsInvitationHost />
    </>,
  );
  return { runtime, loadAdapter, admission, configuration };
}

const invitationTitle = "Help improve NoQuitLingo";

it("waits for a visible safe stop without playback and activates only after Allow", async () => {
  const h = await setup();
  const audio = mobileUsageActivity.observeAudio(
    () => null,
    () => true,
  );
  releases.push(audio.dispose);
  act(() => {
    releases.push(mobileUsageActivity.beginStoppingPoint(() => true));
    audio.status(true);
  });
  expect(screen.queryByText(invitationTitle)).toBeNull();
  expect(h.loadAdapter).not.toHaveBeenCalled();
  act(() => audio.status(false, true)); // Buffering is not a natural stop.
  expect(screen.queryByText(invitationTitle)).toBeNull();
  act(() => audio.status(false, false));
  await screen.findByText(invitationTitle);
  expect(
    screen.getByText(
      /We won't send your reading content, audio, or AI conversations\./,
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(/You can turn this off anytime in Settings\./),
  ).toBeTruthy();
  expect(screen.queryByText(/Recipient:/)).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "See data" }));
  expect(
    screen.getByText(/Recipient: Test recipient \(https:\/\/analytics.test\)/),
  ).toBeTruthy();
  const example = JSON.parse(
    screen.getByText(/"event": "reading_opened"/).props.children,
  );
  expect(example).toEqual(expect.objectContaining({ event: "reading_opened" }));
  expect(example).not.toHaveProperty("api_key");
  expect(example).not.toHaveProperty("batch");
  expect(h.runtime.consent.snapshot().decision).toBe("unset");
  expect(h.loadAdapter).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Done" }));
  fireEvent.press(screen.getByRole("button", { name: "Allow" }));
  await waitFor(() =>
    expect(h.runtime.consent.snapshot().collecting).toBe(true),
  );
  expect(h.loadAdapter).toHaveBeenCalledTimes(1);
});

it("preserves the existing Android disclosure and actions", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const h = await setup();
  act(() => {
    releases.push(mobileUsageActivity.beginStoppingPoint(() => true));
  });
  await screen.findByText(invitationTitle);
  expect(screen.getByText(/Recipient: Test recipient/)).toBeTruthy();
  expect(
    screen.getByText(/Privacy notice: https:\/\/service.test\/privacy/),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Allow analytics" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "See data" })).toBeNull();
  expect(h.loadAdapter).not.toHaveBeenCalled();
});

it("waits for native teardown and offers on the final ownership release without another gesture", async () => {
  const h = await setup();
  let finishStop = () => {};
  const stopped = new Promise<void>((resolve) => {
    finishStop = resolve;
  });
  const lease = await mobileAudioOwnership.claim({
    kind: "podcast-normal",
    ownerId: "invitation-test",
    stop: () => stopped,
    beforeRetire: () => audio.dispose(),
  });
  const audio = mobileUsageActivity.observeAudio(() => null, lease.isCurrent);
  releases.push(() => {
    finishStop();
    void mobileAudioOwnership.stopActive();
  });
  releases.push(audio.dispose);
  act(() => {
    releases.push(mobileUsageActivity.beginStoppingPoint(() => true));
    audio.status(true, true);
  });
  let stopping!: Promise<void>;
  act(() => {
    stopping = mobileAudioOwnership.stopActive();
  });
  expect(screen.queryByText(invitationTitle)).toBeNull();
  await act(async () => {
    finishStop();
    await stopping;
  });
  await screen.findByText(invitationTitle);
  expect(h.loadAdapter).not.toHaveBeenCalled();
});

it.each(["background", "account change"])(
  "retires a popup on %s without saving a late choice or asking again",
  async (reason) => {
    const h = await setup();
    act(() => {
      releases.push(mobileUsageActivity.beginStoppingPoint(() => true));
    });
    await screen.findByText(invitationTitle);
    fireEvent.press(screen.getByRole("button", { name: "See data" }));
    await screen.findByText("Example usage event");
    await act(async () => {
      if (reason === "background") mobileUsageActivity.setVisible(false);
      else
        await h.runtime.admit(
          { ...h.admission, account: "b" },
          h.configuration,
        );
    });
    await waitFor(() => {
      expect(screen.queryByText(invitationTitle)).toBeNull();
      expect(screen.queryByText("Example usage event")).toBeNull();
    });
    act(() => mobileUsageActivity.setVisible(true));
    expect(h.runtime.consent.snapshot().decision).toBe("unset");
    expect(h.loadAdapter).not.toHaveBeenCalled();
    expect(h.runtime.invitation.eligible).toBe(false);
  },
);
