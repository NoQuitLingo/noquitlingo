import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState, Platform, type AppStateStatus } from "react-native";
import type { RealtimeCaptionClientCallbacks } from "@lumoralingo/shared";

import { useRealtimeDictation } from "./useRealtimeDictation";

const mockCapabilities = jest.fn();
const streaming = {
  state: "available",
  mode: "streaming",
  max_seconds: 60,
};
jest.mock("@lumoralingo/shared/client-policy", () => ({
  ...jest.requireActual("@lumoralingo/shared/client-policy"),
  useClientCapabilities: () => mockCapabilities(),
  getClientCapabilitiesSnapshot: () => mockCapabilities(),
}));
const mockPermission = { granted: true, canAskAgain: true, status: "granted" };
const mockGetPermission = jest.fn(async () => mockPermission);
const mockRequestPermission = jest.fn(async () => mockPermission);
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
  requestRecordingPermissionsAsync: () => mockRequestPermission(),
  useAudioStream: ({ onBuffer }: { onBuffer: typeof mockOnBuffer }) => {
    mockOnBuffer = onBuffer;
    return { stream: mockStream };
  },
}));
jest.mock("../../services/voice/RealtimeCaptionClient", () => ({
  createLookupDictationClient: (callbacks: RealtimeCaptionClientCallbacks) => {
    mockCallbacks = callbacks;
    return mockClient;
  },
}));
jest.mock("../diagnostics/previewDiagnostics", () => ({
  beginPreviewDiagnostics: () => null,
}));
jest.mock("../../lib/mobileHaptics", () => ({
  suppressMobileHaptics: () => jest.fn(),
}));

function setup(initiallyAllowed = true) {
  const onChange = jest.fn();
  let granted = initiallyAllowed;
  const canUse = () => granted;
  const confirm = async () => canUse();
  return {
    ...renderHook(
      ({ allowed, sessionKey }) => {
        granted = allowed;
        return useRealtimeDictation({
          sessionKey,
          value: "Please explain:",
          maxChars: 1_000,
          onChange,
          permission: { allowed, canUse, confirm, request: confirm },
        });
      },
      {
        initialProps: {
          allowed: initiallyAllowed,
          sessionKey: "backend-lookup",
        },
      },
    ),
    onChange,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, "OS", "android");
  mockGetPermission.mockResolvedValue(mockPermission);
  mockRequestPermission.mockResolvedValue(mockPermission);
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
  mockCapabilities.mockReturnValue({
    features: { lookup_dictation: streaming },
  });
});

afterEach(() => jest.restoreAllMocks());

it("requires app opt-in and device access before connecting or recording", async () => {
  mockGetPermission.mockResolvedValueOnce({
    granted: false,
    canAskAgain: true,
    status: "undetermined",
  });
  mockRequestPermission.mockResolvedValueOnce({
    granted: false,
    canAskAgain: true,
    status: "denied",
  });
  const { result, rerender } = setup(false);
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.start());
  expect(mockClient.connect).not.toHaveBeenCalled();
  expect(mockGetPermission).not.toHaveBeenCalled();

  rerender({ allowed: true, sessionKey: "backend-lookup" });
  await waitFor(() => expect(result.current.available).toBe(true));
  expect(mockRequestPermission).not.toHaveBeenCalled();
  await act(() => result.current.start());
  expect(mockRequestPermission).toHaveBeenCalledTimes(1);
  expect(mockClient.connect).not.toHaveBeenCalled();
  expect(mockStream.start).not.toHaveBeenCalled();
  expect(result.current.error).toBe(
    "Microphone permission is required for voice input.",
  );
});

it("can retry after a connection failure without asking for the microphone again", async () => {
  mockGetPermission.mockResolvedValueOnce({
    granted: false,
    canAskAgain: true,
    status: "undetermined",
  });
  mockClient.connect.mockRejectedValueOnce({ code: "provider_unavailable" });
  const { result, onChange } = setup();
  await waitFor(() => expect(result.current.available).toBe(true));

  await act(() => result.current.start());
  expect(mockRequestPermission).toHaveBeenCalledTimes(1);
  expect(mockClient.connect).toHaveBeenCalledWith(
    "dictation",
    expect.any(Function),
  );
  expect(mockStream.start).not.toHaveBeenCalled();
  expect(result.current.error).toBe("Voice input failed. Try again.");
  expect(result.current.canStart).toBe(true);
  expect(onChange).not.toHaveBeenCalled();

  await act(() => result.current.start());
  expect(mockRequestPermission).toHaveBeenCalledTimes(1);
  expect(mockStream.start).toHaveBeenCalledTimes(1);
  expect(result.current.error).toBeNull();
  expect(result.current.phase).toBe("listening");
});

it("does not prompt for a lookup that changed while checking OS permission", async () => {
  let resolvePermission!: (permission: typeof mockPermission) => void;
  mockGetPermission.mockImplementationOnce(
    () => new Promise((resolve) => (resolvePermission = resolve)),
  );
  const { result, rerender } = setup();
  await waitFor(() => expect(result.current.available).toBe(true));
  let started!: Promise<void>;
  await act(async () => {
    started = result.current.start();
  });
  expect(mockGetPermission).toHaveBeenCalled();

  rerender({ allowed: true, sessionKey: "another-lookup" });
  await act(async () => {
    resolvePermission({
      granted: false,
      canAskAgain: true,
      status: "undetermined",
    });
    await started;
  });
  expect(mockRequestPermission).not.toHaveBeenCalled();
  expect(mockClient.connect).not.toHaveBeenCalled();
  expect(result.current.phase).toBe("idle");
});

it("uses the caption backend for microphone audio and editable transcripts", async () => {
  const { result, onChange } = setup();
  await waitFor(() => expect(result.current.available).toBe(true));
  await act(() => result.current.start());
  expect(mockClient.connect).toHaveBeenCalledWith(
    "dictation",
    expect.any(Function),
  );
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
  mockCapabilities.mockReturnValue({
    features: {
      captions: streaming,
      dictation: streaming,
      lookup_dictation: { ...streaming, state: "locked" },
    },
  });
  const { result } = setup();
  await act(() => result.current.start());
  expect(result.current.available).toBe(false);
  expect(mockClient.connect).not.toHaveBeenCalled();
  expect(mockStream.start).not.toHaveBeenCalled();
});

it("stops an active microphone when lookup dictation is withdrawn", async () => {
  const { result, rerender } = setup();
  await act(() => result.current.start());
  expect(result.current.phase).toBe("listening");

  mockCapabilities.mockReturnValue({ features: { dictation: streaming } });
  rerender({ allowed: true, sessionKey: "backend-lookup" });
  expect(result.current.available).toBe(false);
  expect(result.current.phase).toBe("idle");
  expect(mockClient.disconnect).toHaveBeenCalledTimes(1);
  expect(mockStream.stop).toHaveBeenCalled();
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
