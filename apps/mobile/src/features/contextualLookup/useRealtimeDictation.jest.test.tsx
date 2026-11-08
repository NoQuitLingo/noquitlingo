import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import type { RealtimeCaptionClientCallbacks } from "@lumoralingo/shared";

import { useRealtimeDictation } from "./useRealtimeDictation";

const mockLoadCapability = jest.fn();
const mockPermission = { granted: true, status: "granted" };
const mockGetPermission = jest.fn(async () => mockPermission);
const mockStream = {
  start: jest.fn(async () => undefined),
  stop: jest.fn(async () => undefined),
};
let mockOnBuffer: (event: {
  data: ArrayBuffer;
  sampleRate: number;
  channels: number;
}) => void;
let mockCallbacks: RealtimeCaptionClientCallbacks;
const mockClient = {
  connect: jest.fn(async () => undefined),
  disconnect: jest.fn(),
  sendAudio: jest.fn(),
  finishInput: jest.fn(async () => {
    const event = {
      type: "session.completed" as const,
      text: "What does this phrase mean?",
      reason: "client_stop" as const,
    };
    mockCallbacks.onCompleted?.(event);
    return event;
  }),
};

// The product must not load the dormant native recognizer, even as a fallback.
jest.mock("expo-speech-recognition", () => {
  throw new Error("Native dictation is not part of the product backend path");
});
jest.mock("expo-audio", () => ({
  getRecordingPermissionsAsync: () => mockGetPermission(),
  requestRecordingPermissionsAsync: () => mockGetPermission(),
  useAudioStream: ({ onBuffer }: { onBuffer: typeof mockOnBuffer }) => {
    mockOnBuffer = onBuffer;
    return { stream: mockStream };
  },
}));
jest.mock("../../services/voice/RealtimeCaptionClient", () => ({
  getRealtimeCaptionCapability: () => mockLoadCapability(),
  RealtimeCaptionClient: jest.fn().mockImplementation((callbacks) => {
    mockCallbacks = callbacks;
    return mockClient;
  }),
}));
jest.mock("../diagnostics/previewDiagnostics", () => ({
  beginPreviewDiagnostics: () => null,
}));
jest.mock("../../lib/mobileHaptics", () => ({
  suppressMobileHaptics: () => jest.fn(),
}));

function setup() {
  const onChange = jest.fn();
  return {
    ...renderHook(() =>
      useRealtimeDictation({
        sessionKey: "backend-lookup",
        value: "Please explain:",
        maxChars: 1_000,
        onChange,
      }),
    ),
    onChange,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
  mockLoadCapability.mockResolvedValue({
    enabled: true,
    mode: "streaming",
    max_seconds: 60,
  });
});

it("uses the caption backend for microphone audio and editable transcripts", async () => {
  const { result, onChange } = setup();
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.start());
  expect(mockClient.connect).toHaveBeenCalledWith("dictation");
  expect(mockStream.start).toHaveBeenCalledTimes(1);

  const pcm = new Uint8Array([0, 0, 1, 0, 255, 127]);
  act(() =>
    mockOnBuffer({ data: pcm.buffer, sampleRate: 16_000, channels: 1 }),
  );
  expect(new Uint8Array(mockClient.sendAudio.mock.calls[0][0])).toEqual(pcm);
  act(() =>
    mockCallbacks.onPartial?.({
      type: "transcript.partial",
      segment_id: 1,
      revision: 1,
      text: "What does",
    }),
  );
  expect(onChange).toHaveBeenLastCalledWith("Please explain: What does");

  await act(() => result.current.stop());
  expect(mockClient.finishInput).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenLastCalledWith(
    "Please explain: What does this phrase mean?",
  );
  expect(result.current.phase).toBe("idle");
});

it("does not fall back to native recognition when the backend is unavailable", async () => {
  mockLoadCapability.mockResolvedValue({
    enabled: false,
    mode: "streaming",
    max_seconds: 0,
  });
  const { result } = setup();
  await waitFor(() => expect(mockLoadCapability).toHaveBeenCalled());
  await act(() => result.current.start());
  expect(result.current.available).toBe(false);
  expect(mockClient.connect).not.toHaveBeenCalled();
  expect(mockStream.start).not.toHaveBeenCalled();
});

it("keeps backend dictation through transient inactivity but cancels on background", async () => {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const originalAddEventListener = AppState.addEventListener;
  AppState.addEventListener = jest
    .fn(originalAddEventListener)
    .mockImplementation((_event, callback) => {
      listeners.add(callback);
      return { remove: () => listeners.delete(callback) };
    });
  const transition = (state: AppStateStatus) => {
    Object.defineProperty(AppState, "currentState", {
      configurable: true,
      value: state,
    });
    listeners.forEach((listener) => listener(state));
  };
  const { result, unmount } = setup();
  try {
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(() => result.current.start());
    act(() => transition("inactive"));
    expect(result.current.phase).toBe("listening");
    expect(mockClient.disconnect).not.toHaveBeenCalled();
    await act(async () => transition("background"));
    expect(result.current.phase).toBe("idle");
    expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    AppState.addEventListener = originalAddEventListener;
  }
});
