import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import { useNativeDictation } from "./useNativeDictation";

type Listener = (event: unknown) => void;
const mockListeners = new Map<string, Set<Listener>>();
const mockEmit = (event: string, payload: unknown = null) => {
  [...(mockListeners.get(event) ?? [])].forEach((listener) =>
    listener(payload),
  );
};
const mockPermission = { granted: true, canAskAgain: true, status: "granted" };
const mockRecognizer = {
  isRecognitionAvailable: jest.fn(() => true),
  getPermissionsAsync: jest.fn(async () => mockPermission),
  requestPermissionsAsync: jest.fn(async () => mockPermission),
  getStateAsync: jest.fn(async () => "inactive"),
  getSupportedLocales: jest.fn(async () => ({
    locales: ["en-US"],
    installedLocales: [],
  })),
  getAudioSessionCategoryAndOptionsIOS: jest.fn(() => ({
    category: "playback",
    categoryOptions: [],
    mode: "default",
  })),
  setCategoryIOS: jest.fn(),
  start: jest.fn(() => mockEmit("start")),
  stop: jest.fn(() => mockEmit("end")),
  abort: jest.fn(() => mockEmit("end")),
  addListener: jest.fn((name: string, listener: Listener) => {
    const listeners = mockListeners.get(name) ?? new Set<Listener>();
    listeners.add(listener);
    mockListeners.set(name, listeners);
    return { remove: () => listeners.delete(listener) };
  }),
};
const mockPause = jest.fn(async () => undefined);
const mockStopSpeech = jest.fn(async () => undefined);
const mockReleaseHaptics = jest.fn();

jest.mock("expo-speech-recognition", () => ({
  get ExpoSpeechRecognitionModule() {
    return mockRecognizer;
  },
}));
jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared"),
  stopShortAudio: () => mockStopSpeech(),
}));
jest.mock("../../services/MobileAudioOwnership", () => ({
  mobileAudioOwnership: {
    pauseActive: () => mockPause(),
    getSnapshot: () => null,
  },
}));
jest.mock("../../lib/mobileHaptics", () => ({
  suppressMobileHaptics: () => mockReleaseHaptics,
}));
jest.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

const resultEvent = (transcript: string, isFinal = false) => ({
  isFinal,
  results: [{ transcript, confidence: 1, segments: [] }],
});

function setup(value = "", maxChars = 1_000, initiallyAllowed = true) {
  const onChange = jest.fn();
  const onComplete = jest.fn();
  let granted = initiallyAllowed;
  const canUse = () => granted;
  const confirm = async () => canUse();
  const hook = renderHook(
    ({
      sessionKey,
      allowed = true,
    }: {
      sessionKey: string;
      allowed?: boolean;
    }) => {
      granted = allowed;
      return useNativeDictation({
        sessionKey,
        value,
        maxChars,
        onChange,
        onComplete,
        permission: { allowed, canUse, confirm, request: confirm },
      });
    },
    { initialProps: { sessionKey: "lookup-a", allowed: initiallyAllowed } },
  );
  return { ...hook, onChange, onComplete };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: "active",
  });
  mockRecognizer.isRecognitionAvailable.mockReturnValue(true);
  mockRecognizer.getPermissionsAsync.mockResolvedValue(mockPermission);
  mockRecognizer.requestPermissionsAsync.mockResolvedValue(mockPermission);
  mockRecognizer.getStateAsync.mockResolvedValue("inactive");
  mockRecognizer.start.mockImplementation(() => mockEmit("start"));
  mockRecognizer.stop.mockImplementation(() => mockEmit("end"));
  mockRecognizer.abort.mockImplementation(() => mockEmit("end"));
});

it("uses native recognition without a configured caption backend and replaces partial hypotheses", async () => {
  const { result, onChange } = setup("Please explain:");
  expect(result.current.available).toBe(true);
  await act(() => result.current.start());
  expect(mockPause).toHaveBeenCalledTimes(1);
  expect(mockStopSpeech).toHaveBeenCalledTimes(1);
  expect(mockRecognizer.start).toHaveBeenCalledWith({
    lang: "en-US",
    interimResults: true,
    maxAlternatives: 1,
    continuous: true,
    recordingOptions: { persist: false },
  });
  expect(result.current.phase).toBe("listening");

  act(() => mockEmit("result", resultEvent("what does")));
  act(() =>
    mockEmit("result", resultEvent("what does this phrase mean?", true)),
  );
  expect(onChange.mock.calls.map(([value]) => value)).toEqual([
    "Please explain: what does",
    "Please explain: what does this phrase mean?",
  ]);
  act(() => mockEmit("end"));
  expect(result.current.phase).toBe("idle");
  expect(mockReleaseHaptics).toHaveBeenCalledTimes(1);
});

it("completes the bounded final draft only after Stop receives its terminal result", async () => {
  const { result, onChange, onComplete } = setup("Why", 12);
  mockRecognizer.stop.mockImplementation(() => undefined);
  await act(() => result.current.start());
  await act(() => result.current.stop());
  expect(onComplete).not.toHaveBeenCalled();
  act(() =>
    mockEmit("result", resultEvent("this particular expression?", true)),
  );
  expect(onChange).toHaveBeenLastCalledWith("Why this par");
  expect(onComplete).not.toHaveBeenCalled();
  act(() => mockEmit("end"));
  expect(result.current.isActive).toBe(false);
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith("Why this par");
});

it("reveals iPhone dictation on opt-in, asks only on live use, and stops on revocation", async () => {
  mockRecognizer.getPermissionsAsync.mockResolvedValue({
    granted: false,
    canAskAgain: true,
    status: "undetermined",
  });
  const { result, rerender } = setup("", 1_000, false);
  expect(result.current.available).toBe(true);
  await act(() => result.current.start());
  expect(mockRecognizer.getPermissionsAsync).not.toHaveBeenCalled();
  expect(mockRecognizer.start).not.toHaveBeenCalled();

  rerender({ sessionKey: "lookup-a", allowed: true });
  expect(result.current.available).toBe(true);
  expect(mockRecognizer.requestPermissionsAsync).not.toHaveBeenCalled();
  await act(() => result.current.start());
  expect(mockRecognizer.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  expect(mockRecognizer.start).toHaveBeenCalledTimes(1);

  rerender({ sessionKey: "lookup-a", allowed: false });
  expect(result.current.available).toBe(true);
  expect(mockRecognizer.abort).toHaveBeenCalledTimes(1);
});

it("does not start capture or reprompt when system access was denied", async () => {
  const denied = { granted: false, canAskAgain: false, status: "denied" };
  mockRecognizer.getPermissionsAsync.mockResolvedValue(denied);
  const { result } = setup();
  await act(() => result.current.start());
  expect(mockRecognizer.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(mockRecognizer.start).not.toHaveBeenCalled();
  expect(mockPause).not.toHaveBeenCalled();
  expect(result.current.phase).toBe("error");
  expect(result.current.error).toMatch(/device settings/i);
});

it("cancels on lookup replacement and ignores the retired native callbacks", async () => {
  const { result, onChange, onComplete, rerender } = setup();
  await act(() => result.current.start());
  const oldResult = [...mockListeners.get("result")!][0];
  rerender({ sessionKey: "lookup-b" });
  expect(mockRecognizer.abort).toHaveBeenCalledTimes(1);
  act(() => oldResult(resultEvent("must not enter the new question", true)));
  expect(onChange).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
  expect(result.current.phase).toBe("idle");
});

it("keeps a cancelled permission request from starting after the next lookup opens", async () => {
  let grant!: (permission: typeof mockPermission) => void;
  mockRecognizer.getPermissionsAsync.mockResolvedValue({
    granted: false,
    canAskAgain: true,
    status: "undetermined",
  });
  mockRecognizer.requestPermissionsAsync.mockReturnValue(
    new Promise((resolve) => {
      grant = resolve;
    }),
  );
  const { result, rerender } = setup();
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.start();
  });
  await waitFor(() =>
    expect(mockRecognizer.requestPermissionsAsync).toHaveBeenCalled(),
  );
  rerender({ sessionKey: "lookup-b" });
  await act(async () => {
    grant(mockPermission);
    await pending;
  });
  expect(mockRecognizer.start).not.toHaveBeenCalled();
  expect(mockPause).not.toHaveBeenCalled();
});

function captureAppStateTransitions() {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const originalAddEventListener = AppState.addEventListener;
  AppState.addEventListener = jest
    .fn(originalAddEventListener)
    .mockImplementation((_name, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
  return {
    transition: (state: AppStateStatus) => {
      Object.defineProperty(AppState, "currentState", {
        configurable: true,
        value: state,
      });
      listeners.forEach((listener) => listener(state));
    },
    restore: () => {
      AppState.addEventListener = originalAddEventListener;
    },
  };
}

it("waits for the foreground before starting native capture", async () => {
  const { transition, restore } = captureAppStateTransitions();
  mockRecognizer.getStateAsync.mockImplementation(async () => {
    transition("inactive");
    return "inactive";
  });
  const { result, unmount } = setup();
  try {
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.start();
    });
    await waitFor(() =>
      expect(mockRecognizer.getStateAsync).toHaveBeenCalled(),
    );
    expect(result.current.phase).toBe("connecting");
    expect(mockRecognizer.start).not.toHaveBeenCalled();
    await act(async () => {
      transition("active");
      await pending;
    });
    expect(result.current.phase).toBe("listening");
  } finally {
    unmount();
    restore();
  }
});

it("keeps listening through a delayed inactive event after granting permission", async () => {
  const { transition, restore } = captureAppStateTransitions();
  let grant!: (permission: typeof mockPermission) => void;
  mockRecognizer.getPermissionsAsync.mockResolvedValue({
    granted: false,
    canAskAgain: true,
    status: "undetermined",
  });
  mockRecognizer.requestPermissionsAsync.mockReturnValue(
    new Promise((resolve) => {
      grant = resolve;
    }),
  );
  const { result, unmount } = setup();
  try {
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.start();
    });
    await waitFor(() =>
      expect(mockRecognizer.requestPermissionsAsync).toHaveBeenCalled(),
    );
    act(() => transition("inactive"));
    await act(async () => {
      grant(mockPermission);
      transition("active");
      await pending;
    });
    expect(result.current.phase).toBe("listening");

    // iOS may still deliver a transient inactive transition as its system UI closes.
    act(() => transition("inactive"));
    expect(result.current.phase).toBe("listening");
    expect(mockRecognizer.abort).not.toHaveBeenCalled();

    act(() => transition("background"));
    expect(result.current.isActive).toBe(false);
    expect(mockRecognizer.abort).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    restore();
  }
});

it("preserves usable dictation when iOS reports no-speech after a partial result", async () => {
  const { result, onChange, onComplete } = setup("Please explain:");
  await act(() => result.current.start());
  act(() => mockEmit("result", resultEvent("how is this phrase used?")));
  act(() =>
    mockEmit("error", { error: "no-speech", message: "No speech detected" }),
  );
  expect(onChange).toHaveBeenLastCalledWith(
    "Please explain: how is this phrase used?",
  );
  expect(result.current.isActive).toBe(false);
  expect(result.current.error).toBeNull();
  expect(onComplete).toHaveBeenCalledTimes(1);
  expect(onComplete).toHaveBeenCalledWith(
    "Please explain: how is this phrase used?",
  );
});

it("explains a native no-speech result rather than showing the generic failure", async () => {
  const { result } = setup();
  await act(() => result.current.start());
  act(() =>
    mockEmit("error", { error: "no-speech", message: "No speech detected" }),
  );
  expect(result.current.isActive).toBe(false);
  expect(result.current.error).toBe(
    "No speech detected. Tap the microphone and try again.",
  );
});

it("exposes a recoverable error without logging the native provider message", async () => {
  const { result, onChange, onComplete } = setup("Existing question");
  await act(() => result.current.start());
  act(() =>
    mockEmit("error", {
      error: "network",
      message: "Private provider details must not appear in the UI",
    }),
  );
  expect(result.current.isActive).toBe(false);
  expect(result.current.error).toBe("Voice input failed. Try again.");
  expect(onChange).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
  expect(mockRecognizer.abort).toHaveBeenCalledTimes(1);
});
