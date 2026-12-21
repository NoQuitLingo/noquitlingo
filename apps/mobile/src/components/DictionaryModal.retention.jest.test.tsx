import React from "react";
import { ScrollView } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../test/renderWithProviders";
import { vocabularyApi } from "@lumoralingo/api";
import { DictionaryModal } from "./DictionaryModal";

let mockAdmission = { scope: "account-a", epoch: 0 };
const mockListeners = new Set<() => void>();
jest.mock("../features/ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    allowed: false,
    request: async () => false,
  }),
}));

jest.mock("react-native-gesture-handler", () =>
  require("../test/reactNativeGestureHandlerMock"),
);

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useAnimatedRef: () => require("react").useRef(null),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
}));
const mockCache = {
  getAdmission: () => mockAdmission,
  subscribe: (listener: () => void) => {
    mockListeners.add(listener);
    return () => {
      mockListeners.delete(listener);
    };
  },
};
jest.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("lucide-react-native", () =>
  Object.fromEntries(
    [
      "BookOpen",
      "Bookmark",
      "Calendar",
      "ChevronDown",
      "ChevronRight",
      "Download",
      "FileText",
      "Image",
      "Languages",
      "Loader2",
      "Mic",
      "Puzzle",
      "RefreshCw",
      "Volume2",
      "X",
    ].map((name) => [name, () => null]),
  ),
);
jest.mock("@lumoralingo/api", () => ({
  vocabularyApi: { getContexts: jest.fn(), getUsages: jest.fn() },
}));

const inspector = {
  found: true,
  sources: [1, 2, 3, 4].map((id) => ({
    sourceId: String(id),
    displayName: `Source ${id}`,
    found: true,
    entries: [
      {
        headword: "tenacious",
        senses: Array.from({ length: 8 }, (_, index) => ({
          definition: `Source ${id} definition ${index + 1}`,
        })),
      },
    ],
  })),
};
const props = {
  visible: true,
  onClose: jest.fn(),
  inspectorData: inspector,
  contextExplanation: null,
  isInspecting: false,
  isExplaining: false,
  selectedWord: "tenacious",
  explainStyle: "default",
  onExplainStyle: jest.fn(),
  onMarkAsKnown: jest.fn(),
  currentSentenceContext: "A tenacious learner.",
};
const selectSource = (id: number) =>
  fireEvent.press(screen.getByRole("tab", { name: `Source ${id}` }));
const bodies = () =>
  screen.queryAllByTestId(/^dictionary-tab-body-/, {
    includeHiddenElements: true,
  });
const expand = () =>
  fireEvent.press(screen.getByLabelText("Show next 3 senses, 3 remaining"));

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockAdmission = { scope: "account-a", epoch: 0 };
  jest.mocked(vocabularyApi.getContexts).mockResolvedValue([]);
  jest.mocked(vocabularyApi.getUsages).mockResolvedValue([]);
});
afterEach(() => {
  jest.useRealTimers();
});

it("preserves expanded definitions when switching back and excludes inactive bodies from touch/accessibility", () => {
  render(<DictionaryModal {...props} />);
  expand();
  expect(screen.getByText("Source 1 definition 8")).toBeVisible();
  selectSource(2);
  expect(screen.queryByText("Source 1 definition 8")).toBeNull();
  const hidden = screen.getByTestId("dictionary-tab-body-source:1", {
    includeHiddenElements: true,
  });
  expect(hidden.props.importantForAccessibility).toBe("no-hide-descendants");
  expect(hidden.props.pointerEvents).toBe("none");
  selectSource(1);
  expect(screen.getByText("Source 1 definition 8")).toBeVisible();
});

it("retains at most three visited bodies and remounts an evicted source on demand", () => {
  render(<DictionaryModal {...props} />);
  expect(bodies()).toHaveLength(1);
  expand();
  for (const id of [2, 3, 4]) selectSource(id);
  expect(bodies()).toHaveLength(3);
  expect(
    screen.queryByTestId("dictionary-tab-body-source:1", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
  selectSource(1);
  expect(screen.getByText("Source 1 definition 1")).toBeVisible();
  expect(screen.queryByText("Source 1 definition 8")).toBeNull();
  expect(bodies()).toHaveLength(3);
});

it("restores each retained tab's scroll offset after the new body layout", () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
  try {
    render(<DictionaryModal {...props} />);
    act(() => jest.advanceTimersByTime(20));
    const scroll = screen.getByTestId("dictionary-modal-scroll");
    fireEvent.scroll(scroll, {
      nativeEvent: { contentOffset: { x: 0, y: 180 } },
    });
    selectSource(2);
    fireEvent(scroll, "contentSizeChange", 360, 1200);
    fireEvent.scroll(scroll, {
      nativeEvent: { contentOffset: { x: 0, y: 50 } },
    });
    selectSource(1);
    fireEvent(scroll, "contentSizeChange", 360, 1400);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 180, animated: false });
    selectSource(2);
    fireEvent(scroll, "contentSizeChange", 360, 1200);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 50, animated: false });
  } finally {
    scrollTo.mockRestore();
  }
});

it("keeps dictionary reading anchored as explanation content grows without moving explanation readers", () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
  try {
    render(<DictionaryModal {...props} />);
    act(() => jest.advanceTimersByTime(20));
    const scroll = screen.getByTestId("dictionary-modal-scroll");
    const viewport = { width: 360, height: 600 };
    fireEvent(scroll, "layout", { nativeEvent: { layout: viewport } });
    const layoutExplanation = (height: number) => {
      fireEvent(screen.getByTestId("dictionary-explanation-flow"), "layout", {
        nativeEvent: { layout: { height } },
      });
      fireEvent(scroll, "contentSizeChange", 360, 1000 + height);
      act(() => jest.advanceTimersByTime(20));
    };
    // iOS saves the reading anchor at drag end, not on every scroll tick.
    const endDrag = (y: number, contentHeight: number) =>
      fireEvent(scroll, "scrollEndDrag", {
        nativeEvent: {
          contentOffset: { x: 0, y },
          layoutMeasurement: viewport,
          contentSize: { width: 360, height: contentHeight },
        },
      });
    layoutExplanation(200);
    endDrag(180, 1200);
    scrollTo.mockClear();
    layoutExplanation(300);
    expect(scrollTo).not.toHaveBeenCalled();

    endDrag(420, 1300);
    layoutExplanation(360);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 480, animated: false });
    // Mirror the native scroll event after the programmatic correction.
    fireEvent.scroll(scroll, {
      nativeEvent: { contentOffset: { x: 0, y: 480 } },
    });
    scrollTo.mockClear();
    selectSource(2);
    fireEvent(scroll, "contentSizeChange", 360, 1200);
    fireEvent.scroll(scroll, {
      nativeEvent: { contentOffset: { x: 0, y: 360 } },
    });
    selectSource(1);
    fireEvent(scroll, "contentSizeChange", 360, 1400);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 480, animated: false });
  } finally {
    scrollTo.mockRestore();
  }
});

it("keeps the latest scroll target during rapid switches before layout", () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
  try {
    render(<DictionaryModal {...props} />);
    act(() => jest.advanceTimersByTime(20));
    const scroll = screen.getByTestId("dictionary-modal-scroll");
    fireEvent.scroll(scroll, {
      nativeEvent: { contentOffset: { x: 0, y: 180 } },
    });
    selectSource(2);
    fireEvent(scroll, "contentSizeChange", 360, 1200);
    fireEvent.scroll(scroll, {
      nativeEvent: { contentOffset: { x: 0, y: 50 } },
    });
    selectSource(1);
    selectSource(2);
    selectSource(1);
    fireEvent(scroll, "contentSizeChange", 360, 1400);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 180, animated: false });
  } finally {
    scrollTo.mockRestore();
  }
});

it("does not replace a user's History selection when dictionary sources arrive", () => {
  const view = render(
    <DictionaryModal
      {...props}
      isInspecting
      inspectorData={{ found: false, sources: [] }}
    />,
  );
  fireEvent.press(screen.getByText("History (0)"));
  view.rerender(<DictionaryModal {...props} />);
  expect(
    screen.getByRole("tab", { name: "History (0)" }).props.accessibilityState
      .selected,
  ).toBe(true);
  expect(screen.queryByText("Source 1 definition 1")).toBeNull();
  selectSource(1);
  expect(screen.getByText("Source 1 definition 1")).toBeVisible();
});

it("retires tab state on word, scene, account epoch and close/reopen boundaries", () => {
  const view = render(<DictionaryModal {...props} />);
  const checkFresh = () => {
    expect(bodies()).toHaveLength(1);
    expect(screen.queryByText("Source 1 definition 8")).toBeNull();
  };
  expand();
  view.rerender(<DictionaryModal {...props} selectedWord="resilient" />);
  checkFresh();
  expand();
  view.rerender(
    <DictionaryModal
      {...props}
      selectedWord="resilient"
      currentSentenceContext="A new scene."
    />,
  );
  checkFresh();
  expand();
  selectSource(2);
  act(() => {
    // Same account string, different A→B→A runtime admission.
    mockAdmission = { scope: "account-a", epoch: 2 };
    mockListeners.forEach((listener) => listener());
  });
  checkFresh();
  view.rerender(<DictionaryModal {...props} visible={false} />);
  expect(bodies()).toHaveLength(0);
  view.rerender(<DictionaryModal {...props} />);
  checkFresh();
});

it("updates retained content and removes withdrawn sources rather than freezing their props", () => {
  const view = render(<DictionaryModal {...props} />);
  selectSource(2);
  view.rerender(
    <DictionaryModal
      {...props}
      inspectorData={{
        found: true,
        sources: [
          {
            ...inspector.sources[1],
            entries: [
              {
                headword: "tenacious",
                senses: [{ definition: "Fresh definition" }],
              },
            ],
          },
        ],
      }}
    />,
  );
  expect(screen.getByText("Fresh definition")).toBeVisible();
  expect(
    screen.queryByTestId("dictionary-tab-body-source:1", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
  expect(
    screen.queryByText("Source 2 definition 1", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
});

it("finishes an in-flight usages read while another tab is visible, without duplicate reads on return", async () => {
  let resolve!: (items: any[]) => void;
  jest.mocked(vocabularyApi.getUsages).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  render(<DictionaryModal {...props} />);
  await act(async () => {
    jest.advanceTimersByTime(450);
  });
  expect(screen.queryByRole("tab", { name: /usages/i })).toBeNull();
  selectSource(2);
  await act(async () =>
    resolve([
      {
        id: 1,
        source_type: "epub",
        source_title: "Usage book",
        context_sentence: "A tenacious learner kept going.",
      },
    ]),
  );
  expect(screen.queryByText("Usage book")).toBeNull();
  fireEvent.press(screen.getByText("Usages (1)"));
  expect(screen.getByText("Usage book")).toBeVisible();
  selectSource(2);
  fireEvent.press(screen.getByText("Usages (1)"));
  expect(screen.getByText("Usage book")).toBeVisible();
  expect(vocabularyApi.getUsages).toHaveBeenCalledTimes(1);
});

it("rejects old lookup responses after an account transition", async () => {
  let resolve!: (items: any[]) => void;
  jest.mocked(vocabularyApi.getUsages).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  render(<DictionaryModal {...props} />);
  await act(async () => {
    jest.advanceTimersByTime(450);
  });
  act(() => {
    mockAdmission = { scope: "account-b", epoch: 1 };
    mockListeners.forEach((listener) => listener());
  });
  await act(async () => {
    jest.advanceTimersByTime(450);
  });
  await act(async () =>
    resolve([
      {
        id: 1,
        source_type: "epub",
        source_title: "Old private book",
        context_sentence: "Old usage.",
      },
    ]),
  );
  expect(screen.queryByRole("tab", { name: /usages/i })).toBeNull();
  expect(
    screen.queryByText("Old private book", { includeHiddenElements: true }),
  ).toBeNull();
  expect(vocabularyApi.getUsages).toHaveBeenCalledTimes(2);
});
