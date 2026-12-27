import React, { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  createStandaloneLookupSession,
  type StandaloneLookupDependencies,
} from "@noquitlingo/shared";
import type { StandaloneLookupExplainResponse } from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import { Platform } from "react-native";
import type { useStandaloneLookupDictation } from "./useStandaloneLookupDictation";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
import { StandaloneLookupScreen } from "./StandaloneLookupScreen";

let mockSession: ReturnType<typeof createStandaloneLookupSession>;
let mockExplanationLocale: "en-US" | "zh-CN" = "en-US";
let lookupAccess: "online" | "guest";
const mockDictation: ReturnType<typeof useStandaloneLookupDictation> = {
  available: true,
  canStart: true,
  error: null,
  isActive: false,
  phase: "idle",
  start: jest.fn(async () => undefined),
  stop: jest.fn(async () => undefined),
};
let mockDictationOptions: Parameters<typeof useStandaloneLookupDictation>[0];
jest.mock("./useStandaloneLookupDictation", () => ({
  useStandaloneLookupDictation: (
    options: Parameters<typeof useStandaloneLookupDictation>[0],
  ) => {
    mockDictationOptions = options;
    return mockDictation;
  },
}));
jest.mock("./useStandaloneLookup", () => ({
  useStandaloneLookup: () => {
    const { useSyncExternalStore } = require("react");
    return {
      state: useSyncExternalStore(
        mockSession.subscribe,
        mockSession.getSnapshot,
      ),
      session: mockSession,
    };
  },
}));
jest.mock("@noquitlingo/store", () => ({
  useSettingsStore: (select: (settings: unknown) => unknown) =>
    select({ explanationLocale: mockExplanationLocale }),
}));
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => unknown) =>
    require("react").useEffect(effect, [effect]),
}));
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: require("react-native").View,
}));
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("lucide-react-native", () => ({
  Mic: () => null,
  Square: () => null,
  X: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
}));
// Native source rendering has its own adapter/device coverage. This suite owns
// submission, automatic routing, stage controls and transient delivery, not paint.
jest.mock("./StandaloneDictionaryResults", () => ({
  StandaloneDictionaryResults: ({
    showDictionary = true,
    renderLayout,
  }: {
    showDictionary?: boolean;
    renderLayout?: (parts: unknown) => React.ReactNode;
  }) => {
    const React = require("react");
    const scrollGesture = React.useMemo(
      () => require("react-native-gesture-handler").Gesture.Native(),
      [],
    );
    const viewport = showDictionary
      ? require("react").createElement(
          require("react-native").Text,
          null,
          "Dictionary results",
        )
      : null;
    return renderLayout
      ? renderLayout({ tabBar: null, viewport, scrollGesture })
      : viewport;
  },
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { resolve, reject, promise };
}
let replies: Array<
  ReturnType<typeof deferred<StandaloneLookupExplainResponse>>
>;
const explain = jest.fn<
  ReturnType<StandaloneLookupDependencies["explain"]>,
  Parameters<StandaloneLookupDependencies["explain"]>
>();
const observe = jest.fn<
  ReturnType<StandaloneLookupDependencies["observeDictionary"]>,
  Parameters<StandaloneLookupDependencies["observeDictionary"]>
>();
beforeEach(() => {
  jest.clearAllMocks();
  resetNativeNoticesForTests();
  replies = [];
  mockExplanationLocale = "en-US";
  lookupAccess = "online";
  mockDictation.available = true;
  mockDictation.canStart = true;
  mockDictation.error = null;
  mockDictation.isActive = false;
  mockDictation.phase = "idle";
  explain.mockImplementation(() => {
    const reply = deferred<StandaloneLookupExplainResponse>();
    replies.push(reply);
    return reply.promise;
  });
  observe.mockImplementation((options) => {
    options.onChange({
      data: { word: options.text, found: false, sources: [] },
      pending: false,
    });
    return { dispose: jest.fn(), retry: jest.fn() };
  });
  mockSession = createStandaloneLookupSession({
    access: () => lookupAccess,
    explanationLocale: () => mockExplanationLocale,
    captureLocalGuard: () => () => true,
    captureRemoteGuard: () => () => true,
    observeDictionary: observe,
    explain,
  });
});
afterEach(() => {
  act(() => mockSession.dispose());
});

it("submits deliberately and retains the brief across detail loading and failure", async () => {
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  fireEvent.changeText(
    screen.getByTestId("dictionary-search-input"),
    "take it for granted",
  );
  expect(observe).not.toHaveBeenCalled();
  expect(explain).not.toHaveBeenCalled();
  fireEvent(screen.getByTestId("dictionary-search-input"), "submitEditing");
  expect(explain).toHaveBeenCalledWith(
    {
      text: "take it for granted",
      stage: "brief",
      learning_language: "en",
      explanation_locale: "en-US",
    },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(async () => {
    replies[0].resolve({
      stage: "brief",
      explanation: "Assume it is always available.",
    });
  });
  // Native layout makes the measured brief visible; RNTL does not run Yoga.
  fireEvent(screen.getByTestId("standalone-explanation-page-brief"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 180 } },
  });
  fireEvent(screen.getByTestId("standalone-brief"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 52 } },
  });
  fireEvent.press(screen.getByRole("tab", { name: "More detail" }));
  expect(explain).toHaveBeenLastCalledWith(
    {
      text: "take it for granted",
      stage: "detail",
      learning_language: "en",
      explanation_locale: "en-US",
    },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  fireEvent.press(screen.getByTestId("standalone-explanation-dot-0"));
  expect(screen.getByText("Assume it is always available.")).toBeVisible();
  fireEvent.press(screen.getByRole("tab", { name: "More detail" }));
  expect(explain).toHaveBeenCalledTimes(2);
  await act(async () => {
    replies[1].reject(new Error("provider-private failure"));
  });
  expect(screen.queryByText("provider-private failure")).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(getActiveNativeNotice()).toMatchObject({
    tone: "warning",
    message: message(
      "learning:sentenceStudy.errors.explanationUnavailableMessage",
    ),
  });
  fireEvent.press(screen.getByTestId("standalone-explanation-dot-0"));
  expect(screen.getByText("Assume it is always available.")).toBeVisible();
});

it("offers sign-in for an explanation-only search as a guest", () => {
  lookupAccess = "guest";
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  const input = screen.getByTestId("dictionary-search-input");
  fireEvent.changeText(input, "The early bird usually catches the worm");
  fireEvent(input, "submitEditing");

  expect(explain).not.toHaveBeenCalled();
  expect(getActiveNativeNotice()).toMatchObject({
    tone: "warning",
    message: message("dictionary:lookup.signInForExplanationNotice"),
  });
});

it("automatically explains an expression and uses the Settings language for explicit detail", async () => {
  mockExplanationLocale = "zh-CN";
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  fireEvent.changeText(
    screen.getByTestId("dictionary-search-input"),
    "in spite of",
  );
  fireEvent(screen.getByTestId("dictionary-search-input"), "submitEditing");
  expect(explain).toHaveBeenCalledWith(
    {
      text: "in spite of",
      stage: "brief",
      learning_language: "en",
      explanation_locale: "zh-CN",
    },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(async () => {
    replies[0].resolve({ stage: "brief", explanation: "Despite something." });
  });
  fireEvent.press(screen.getByRole("tab", { name: "Explain in 简体中文" }));
  expect(explain).toHaveBeenLastCalledWith(
    {
      text: "in spite of",
      stage: "detail",
      learning_language: "en",
      explanation_locale: "zh-CN",
    },
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it.each(["ios", "android"] as const)(
  "opens %s search without a Search icon and submits single words from the keyboard",
  (platform) => {
    const originalPlatform = Platform.OS;
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: platform,
    });
    try {
      render(<StandaloneLookupScreen onClose={jest.fn()} />);
      expect(screen.queryByTestId("dictionary-search-submit")).toBeNull();
      expect(screen.queryByTestId("dictionary-screen-title")).toBeNull();
      expect(screen.queryByRole("tab")).toBeNull();
      const input = screen.getByTestId("dictionary-search-input");
      expect(input.props.autoFocus).toBe(true);
      expect(input.props.returnKeyType).toBe("search");
      fireEvent.changeText(input, "state-of-the-art");
      fireEvent(input, "submitEditing");
      expect(screen.getByText("Dictionary results")).toBeVisible();
      expect(explain).not.toHaveBeenCalled();
      expect(screen.queryByTestId("standalone-brief")).toBeNull();
      expect(screen.queryByTestId("standalone-explain-more")).toBeNull();
    } finally {
      Object.defineProperty(Platform, "OS", {
        configurable: true,
        value: originalPlatform,
      });
    }
  },
);

it("consumes external text once, keeps the keyboard opt-in and rejects oversized input without clipping it", async () => {
  const selection = "z".repeat(2001);
  const entry = { id: "one", read: jest.fn().mockResolvedValue(selection) };
  render(
    <StrictMode>
      <StandaloneLookupScreen externalEntry={entry} onClose={jest.fn()} />
    </StrictMode>,
  );
  const input = await screen.findByDisplayValue(selection);
  expect(entry.read).toHaveBeenCalledTimes(1);
  // Configuration boundary only; real OS keyboard state is device acceptance.
  expect(input.props.autoFocus).toBe(false);
  expect(getActiveNativeNotice()).toMatchObject({
    tone: "warning",
    message: message("dictionary:lookup.tooLong", { limit: "2,000" }),
  });
  expect(explain).not.toHaveBeenCalled();
  expect(observe).not.toHaveBeenCalled();
  fireEvent.changeText(input, "hello");
  fireEvent(input, "submitEditing");
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({ text: "hello", remote: true }),
  );
  expect(explain).not.toHaveBeenCalled();
});

it("does not submit a delayed external selection after Close, even before route unmount", async () => {
  const selected = deferred<string | null>();
  const close = jest.fn();
  render(
    <StandaloneLookupScreen
      externalEntry={{ id: "late", read: () => selected.promise }}
      onClose={close}
    />,
  );
  await act(async () => {});
  fireEvent.press(screen.getByTestId("dictionary-close"));
  await act(async () => {
    selected.resolve("late selected expression");
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(explain).not.toHaveBeenCalled();
  expect(observe).not.toHaveBeenCalled();
  expect(screen.getByTestId("dictionary-search-input").props.value).toBe("");
});

it("keeps naturally completed dictation as a draft without a Stop tap", () => {
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  const buttons = screen.getAllByRole("button");
  expect(buttons.at(-1)?.props.testID).toBe("dictionary-search-dictation");
  fireEvent.press(screen.getByRole("button", { name: "Start voice input" }));
  expect(mockDictation.start).toHaveBeenCalledTimes(1);

  act(() => {
    mockDictationOptions.onChange("hello");
    mockDictationOptions.onComplete?.("hello");
  });
  const input = screen.getByTestId("dictionary-search-input");
  expect(input).toHaveDisplayValue("hello");
  expect(observe).not.toHaveBeenCalled();
  expect(explain).not.toHaveBeenCalled();
  fireEvent(input, "submitEditing");
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({ text: "hello", remote: true }),
  );
});

it("searches the finalized transcript exactly once after an explicit Stop tap", () => {
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  fireEvent.press(screen.getByRole("button", { name: "Start voice input" }));
  mockDictation.canStart = false;
  mockDictation.isActive = true;
  mockDictation.phase = "listening";
  act(() => mockDictationOptions.onChange("hel"));

  // Stop must stay reachable even while partial text occupies the field.
  fireEvent.press(screen.getByRole("button", { name: "Stop voice input" }));
  expect(mockDictation.stop).toHaveBeenCalledTimes(1);
  expect(observe).not.toHaveBeenCalled();
  const complete = mockDictationOptions.onComplete!;
  mockDictation.canStart = true;
  mockDictation.isActive = false;
  mockDictation.phase = "idle";
  act(() => {
    mockDictationOptions.onChange("hello");
    complete("hello");
  });
  expect(observe).toHaveBeenCalledWith(
    expect.objectContaining({ text: "hello", remote: true }),
  );
  act(() => complete("hello"));
  expect(observe).toHaveBeenCalledTimes(1);
});

it("hides idle voice input for existing text and restores it after Clear", () => {
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  expect(screen.getByTestId("dictionary-search-dictation")).toBeTruthy();
  fireEvent.changeText(screen.getByTestId("dictionary-search-input"), "hello");
  expect(screen.queryByTestId("dictionary-search-dictation")).toBeNull();
  fireEvent.press(
    screen.getByRole("button", { name: "Clear dictionary search" }),
  );
  expect(screen.getByTestId("dictionary-search-dictation")).toBeTruthy();
  expect(observe).not.toHaveBeenCalled();
});

it("does not auto-search a late final transcript after Close", () => {
  const onClose = jest.fn();
  render(<StandaloneLookupScreen onClose={onClose} />);
  fireEvent.press(screen.getByRole("button", { name: "Start voice input" }));
  mockDictation.canStart = false;
  mockDictation.isActive = true;
  mockDictation.phase = "listening";
  act(() => mockDictationOptions.onChange("hel"));
  fireEvent.press(screen.getByRole("button", { name: "Stop voice input" }));
  const complete = mockDictationOptions.onComplete!;
  fireEvent.press(screen.getByTestId("dictionary-close"));
  act(() => complete("hello"));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(observe).not.toHaveBeenCalled();
  expect(explain).not.toHaveBeenCalled();
});

it("locks editing, Clear and keyboard submission during dictation and exposes Stop", () => {
  const props = { onClose: jest.fn() };
  const view = render(<StandaloneLookupScreen {...props} />);
  fireEvent.changeText(screen.getByTestId("dictionary-search-input"), "hello");
  mockDictation.canStart = false;
  mockDictation.isActive = true;
  mockDictation.phase = "listening";
  view.rerender(<StandaloneLookupScreen {...props} />);

  const input = screen.getByTestId("dictionary-search-input");
  expect(input).toHaveProp("editable", false);
  expect(
    screen.getByRole("button", { name: "Clear dictionary search" }),
  ).toBeDisabled();
  fireEvent(input, "submitEditing");
  expect(observe).not.toHaveBeenCalled();
  expect(explain).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Stop voice input" }));
  expect(mockDictation.stop).toHaveBeenCalledTimes(1);

  mockDictation.phase = "finalizing";
  view.rerender(<StandaloneLookupScreen {...props} />);
  expect(screen.getByTestId("dictionary-search-dictation")).toBeDisabled();
});

it("does not add voice input to Android search", () => {
  const originalPlatform = Platform.OS;
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: "android",
  });
  try {
    render(<StandaloneLookupScreen onClose={jest.fn()} />);
    expect(screen.queryByTestId("dictionary-search-dictation")).toBeNull();
  } finally {
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: originalPlatform,
    });
  }
});

it("shows voice errors as a dismissible notice without adding inline search text", () => {
  mockDictation.error = "Voice input failed. Try again.";
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  expect(getActiveNativeNotice()).toMatchObject({
    message: mockDictation.error,
    tone: "warning",
  });
  expect(screen.queryByText(mockDictation.error)).toBeNull();
});
