import React, { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  createStandaloneLookupSession,
  type StandaloneLookupDependencies,
} from "@lumoralingo/shared";
import type { StandaloneLookupExplainResponse } from "@lumoralingo/api";
import { message } from "@lumoralingo/i18n";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
import { StandaloneLookupScreen } from "./StandaloneLookupScreen";

let mockSession: ReturnType<typeof createStandaloneLookupSession>;
let mockExplanationLocale: "en-US" | "zh-CN" = "en-US";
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
jest.mock("@lumoralingo/store", () => ({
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
  Search: () => null,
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
    access: () => "online",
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
  fireEvent.press(screen.getByTestId("dictionary-search-submit"));
  expect(explain).toHaveBeenCalledWith(
    {
      text: "take it for granted",
      stage: "brief",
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

it("automatically explains an expression and uses the Settings language for explicit detail", async () => {
  mockExplanationLocale = "zh-CN";
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  fireEvent.changeText(
    screen.getByTestId("dictionary-search-input"),
    "in spite of",
  );
  fireEvent.press(screen.getByTestId("dictionary-search-submit"));
  expect(explain).toHaveBeenCalledWith(
    { text: "in spite of", stage: "brief", explanation_locale: "zh-CN" },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(async () => {
    replies[0].resolve({ stage: "brief", explanation: "Despite something." });
  });
  fireEvent.press(screen.getByRole("tab", { name: "Explain in 简体中文" }));
  expect(explain).toHaveBeenLastCalledWith(
    { text: "in spite of", stage: "detail", explanation_locale: "zh-CN" },
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("opens directly into the search box and keeps single words dictionary-only", () => {
  render(<StandaloneLookupScreen onClose={jest.fn()} />);
  expect(screen.queryByTestId("dictionary-screen-title")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  const input = screen.getByTestId("dictionary-search-input");
  expect(input.props.autoFocus).toBe(true);
  fireEvent.changeText(input, "state-of-the-art");
  fireEvent.press(screen.getByTestId("dictionary-search-submit"));
  expect(screen.getByText("Dictionary results")).toBeVisible();
  expect(explain).not.toHaveBeenCalled();
  expect(screen.queryByTestId("standalone-brief")).toBeNull();
  expect(screen.queryByTestId("standalone-explain-more")).toBeNull();
});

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
  fireEvent.press(screen.getByTestId("dictionary-search-submit"));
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
