import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { AppState, Platform } from "react-native";
import {
  createAssistantSession,
  labCallControls,
  type AssistantController,
  type AssistantLesson,
  type View as AssistantView,
} from "@noquitlingo/shared/assistant";
import { setupUser } from "../../../test/renderWithProviders";
import { MobileLiveAssistantHost } from "../screens/MobileLiveAssistantHost";
import {
  AssistantLabControls,
  AssistantMessageInput,
} from "./AssistantLabControls";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("react-native-gesture-handler", () => ({
  ...require("../../../test/reactNativeGestureHandlerMock"),
  Pressable: require("react-native").Pressable,
}));
jest.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowLeft: Icon,
    Camera: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    MessageCircle: Icon,
    Mic: Icon,
    MicOff: Icon,
    Phone: Icon,
    PhoneOff: Icon,
    VideoOff: Icon,
    Volume1: Icon,
    VolumeX: Icon,
  };
});
jest.mock("expo-router", () => ({
  useGlobalSearchParams: () => ({}),
  useRouter: () => ({}),
}));
jest.mock("../../../lib/platform-init", () => ({ getApiBaseUrl: () => "" }));
jest.mock("./LessonWorkbench", () => ({ LessonWorkbench: () => null }));
const mockRequestCameraPermission = jest.fn();
jest.mock("expo-camera", () => ({
  Camera: {
    getCameraPermissionsAsync: async () => ({
      granted: false,
      canAskAgain: true,
    }),
    requestCameraPermissionsAsync: () => mockRequestCameraPermission(),
  },
  CameraView: require("react-native").View,
}));
jest.mock("@shopify/react-native-skia", () => ({}));
jest.mock("../mobileLiveAssistantEntry", () => ({
  ReportAssistantSettingsDock: require("react").createContext(() => {}),
  useMobileAssistantTextChat: () => [true],
}));
const mockStart = jest.fn();
let mockSupportsText: boolean;
jest.mock("@noquitlingo/shared/assistant", () => ({
  ...jest.requireActual("@noquitlingo/shared/assistant"),
  createAssistantSession: jest.fn(),
  useAssistantConnect: () => ({
    supportsText: mockSupportsText,
    status: "ready",
    canConnect: true,
    hasModels: true,
    label: (_: unknown, mic: boolean) =>
      mic ? "Connect with mic" : "Connect without mic",
    start: mockStart,
  }),
}));

const idle: AssistantView = {
  state: "idle",
  provider: null,
  profile: null,
  mic: false,
  micStarting: false,
  canInterrupt: false,
  outputMuted: false,
  textPending: false,
  cameraLimits: null,
  camera: null,
  cameraSharing: false,
  actions: [],
  selected: [],
  timeline: [],
};

const call: AssistantView = {
  ...idle,
  state: "ready",
  provider: "gemini",
  mic: true,
  cameraLimits: { max_bytes: 98304, max_edge: 640, min_interval_ms: 1000 },
};

const setSurface = () => {};
function floatingHost(surface: "call" | "trigger") {
  return (
    <MobileLiveAssistantHost
      offered
      route="/"
      pathname="/"
      origin="http://localhost"
      scope="test"
      isTabScreen
      focusLayout={false}
      setSurface={setSurface}
      surface={surface}
    />
  );
}

it.each([
  { os: "android", resultFirst: false, granted: true },
  { os: "android", resultFirst: true, granted: true },
  { os: "android", resultFirst: true, granted: false },
  { os: "ios", resultFirst: true, granted: true },
] as const)(
  "keeps Talk connected through $os camera permission (resultFirst=$resultFirst, granted=$granted)",
  async ({ os, resultFirst, granted }) => {
    const platform = jest.replaceProperty(Platform, "OS", os);
    const originalState = AppState.currentState;
    const listeners = jest.mocked(AppState.addEventListener);
    listeners.mockClear();
    const emit = (
      event: "change" | "focus" | "blur",
      state = AppState.currentState,
    ) =>
      act(() => {
        AppState.currentState = state;
        for (const [type, notify] of [...listeners.mock.calls]) {
          if (type === event) notify(state);
        }
      });
    try {
      AppState.currentState = "active";
      const permission = Promise.withResolvers<{ granted: boolean }>();
      mockRequestCameraPermission
        .mockClear()
        .mockReturnValueOnce(permission.promise);
      const stop = jest.fn();
      const failed = jest.fn();
      const requesting = {
        ...call,
        camera: { signal: new AbortController().signal, failed },
      };
      let view: typeof call | typeof requesting = call;
      const controller = {
        get: () => view,
        subscribe: () => () => {},
        stop,
        cameraOn() {
          view = requesting;
        },
        cameraOff() {},
        refreshScene() {},
      } as unknown as AssistantController;
      jest.mocked(createAssistantSession).mockReturnValue(controller);
      const { rerender } = render(floatingHost("call"));
      await setupUser().press(
        screen.getByRole("button", { name: "Share camera" }),
      );
      await act(async () => rerender(floatingHost("call")));
      expect(mockRequestCameraPermission).toHaveBeenCalledTimes(1);

      const preview = () => screen.queryByLabelText("Live camera preview");
      const answer = () => act(async () => permission.resolve({ granted }));
      if (os === "android") emit("blur");
      emit("change", os === "android" ? "background" : "inactive");
      if (resultFirst) await answer();
      expect(preview()).toBeNull();
      emit("change", "active");
      if (os === "android") {
        expect(preview()).toBeNull();
        emit("focus");
      }
      if (!resultFirst) {
        expect(preview()).toBeNull();
        await answer();
      }
      expect(stop).not.toHaveBeenCalled();
      expect(!!preview()).toBe(granted);
      // Initial denial is a camera-only failure, not a revoked grant.
      if (!granted) expect(failed).toHaveBeenCalledWith();

      // Even before the preview is ready, leaving the app must end the call.
      emit("change", "background");
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      AppState.currentState = originalState;
      platform.restore();
    }
  },
);

it.each(["floating", "lab"])(
  "keeps %s voice-only calls usable without a composer",
  async (surface) => {
    const user = setupUser();
    let view = idle;
    const toggleOutputMute = jest.fn();
    const controller = {
      get: () => view,
      subscribe: () => () => {},
      stop() {},
      cameraOff() {},
      refreshScene() {},
      toggleOutputMute,
    } as unknown as AssistantController;
    jest.mocked(createAssistantSession).mockReturnValue(controller);
    const controls = () =>
      surface === "floating" ? (
        floatingHost(view.state === "idle" ? "trigger" : "call")
      ) : (
        <AssistantLabControls
          controller={controller}
          state={view}
          lesson={{} as AssistantLesson}
          speakerActive={null}
          onBack={() => {}}
        >
          {null}
        </AssistantLabControls>
      );
    mockSupportsText = true;
    const { rerender } = render(controls());
    expect(
      screen.getByRole("button", { name: "Connect without mic" }),
    ).toBeTruthy();
    mockSupportsText = false;
    rerender(controls());
    expect(
      screen.queryByRole("button", { name: "Connect without mic" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: surface === "lab" ? "Connect with mic" : "Talk",
      }),
    ).toBeEnabled();
    expect(mockStart).not.toHaveBeenCalled();

    // A changed model offer must not override the connected profile.
    mockSupportsText = true;
    view = {
      ...call,
      profile: {
        conversation_mode: "full_duplex",
        tool_mode: "native",
        playback_mode: "continuous",
        supports_text: false,
        supports_camera: true,
        camera_mode: "continuous",
        supports_recovery: false,
      },
      timeline: [
        {
          kind: "message",
          role: "assistant",
          id: "a",
          audio: true,
          text: "Spoken reply",
        },
        { kind: "tool", id: "t", name: "read_context" },
      ],
    };
    rerender(controls());
    expect(screen.getByRole("button", { name: /Share camera/ })).toBeEnabled();
    await user.press(
      screen.getByRole("button", { name: "Mute assistant audio" }),
    );
    expect(toggleOutputMute).toHaveBeenCalledTimes(1);
    if (surface === "floating") {
      await user.press(
        screen.getByRole("button", { name: "Message Assistant" }),
      );
    }
    expect(screen.getByText("Spoken reply")).toBeTruthy();
    expect(screen.getByText("read_context")).toBeTruthy();
    expect(screen.queryByPlaceholderText(/^Message /)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  },
);

it("keeps text and output mute together for existing full-duplex profiles", () => {
  const { input } = labCallControls({
    ...idle,
    state: "ready",
    provider: "openai_live",
    outputMuted: true,
    profile: {
      conversation_mode: "full_duplex",
      tool_mode: "delegated",
      playback_mode: "continuous",
      supports_camera: true,
      supports_recovery: false,
    },
  });
  render(
    <AssistantMessageInput {...input} controller={{} as AssistantController} />,
  );
  expect(screen.getByPlaceholderText("Message OpenAI GPT-Live")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Unmute assistant audio" }),
  ).toBeEnabled();
});
