import React from "react";
import { render, screen } from "@testing-library/react-native";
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
        <MobileLiveAssistantHost
          offered
          route="/"
          pathname="/"
          origin="http://localhost"
          scope="test"
          isTabScreen
          focusLayout={false}
          setSurface={() => {}}
          surface={view.state === "idle" ? "trigger" : "call"}
        />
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
      ...idle,
      state: "ready",
      provider: "gemini",
      mic: true,
      profile: {
        conversation_mode: "full_duplex",
        tool_mode: "native",
        playback_mode: "continuous",
        supports_text: false,
        supports_camera: true,
        camera_mode: "continuous",
        supports_recovery: false,
      },
      cameraLimits: { max_bytes: 98304, max_edge: 640, min_interval_ms: 1000 },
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
