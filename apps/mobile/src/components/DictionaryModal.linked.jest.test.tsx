import React from "react";
import { View } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { DictionaryModal } from "./DictionaryModal";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "./ui/nativeNotice";
import type {
  LocalDictionaryRequest,
  LocalDictionaryResponse,
} from "@lumoralingo/shared/local-dictionaries";

const mockRequest = jest.fn(
  async (_r: LocalDictionaryRequest): Promise<LocalDictionaryResponse> => ({
    status: "ok",
    data: null,
  }),
);
jest.mock("react-native-gesture-handler", () =>
  require("../test/reactNativeGestureHandlerMock"),
);

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
}));
jest.mock("../../modules/local-dictionaries", () => ({
  localDictionaryPort: {
    available: true,
    request: (r: LocalDictionaryRequest) => mockRequest(r),
    subscribe: () => () => undefined,
  },
  isLocalDictionaryAvailable: () => true,
}));
const mockUnmount = jest.fn();
const MockNativeView = (
  props: React.ComponentProps<typeof View> & { page: string },
) => {
  const id = JSON.parse(props.page).pageId;
  React.useEffect(
    () => () => {
      mockUnmount(id);
    },
    [id],
  );
  return <View {...props} testID="linked-native-view" />;
};
jest.mock("../../modules/local-dictionaries/src/LocalDictionaryView", () => ({
  getLocalDictionaryView: () => MockNativeView,
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));
const mockAdmission = { scope: "account-a", epoch: 0 };
jest.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({
    getAdmission: () => mockAdmission,
    subscribe: () => () => undefined,
  }),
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
  authService: {
    captureLocalAdmissionGuard: () => {
      const epoch = mockAdmission.epoch;
      return () => mockAdmission.epoch === epoch;
    },
  },
  vocabularyApi: {
    getContexts: jest.fn().mockResolvedValue([]),
    getUsages: jest.fn().mockResolvedValue([]),
  },
}));
const source = (id: string) => ({
  sourceId: `device:${id}`,
  displayName: id,
  source: { origin: "device" as const, installationId: id },
  revision: "r1",
  found: true,
  entries: [],
  status: "found" as const,
  body: {
    kind: "html" as const,
    documents: [{ documentId: id + "doc", headword: "US" }],
    total: 1,
  },
});
const props = {
  visible: true,
  onClose: jest.fn(),
  inspectorData: {
    word: "US",
    found: true,
    lookupPolicy: "local-only",
    sources: [source("one"), source("two")],
  },
  contextExplanation: null,
  isInspecting: false,
  isExplaining: false,
  selectedWord: "us",
  explainStyle: "default",
  generatedImage: null,
  isGeneratingImage: false,
  imagePrompt: null,
  onExplainStyle: jest.fn(),
  onGenerateImage: jest.fn(),
  onMarkAsKnown: jest.fn(),
  onLookupTerm: jest.fn(),
  currentSentenceContext: "US and us.",
};
beforeEach(() => {
  jest.clearAllMocks();
  resetNativeNoticesForTests();
});
const nativeView = () =>
  screen.getByTestId("linked-native-view", { includeHiddenElements: true });
const nativePage = () => JSON.parse(nativeView().props.page);
const nativeEvent = (value: object) =>
  fireEvent(nativeView(), "dictionaryEvent", {
    nativeEvent: { message: JSON.stringify(value) },
  });

it("mounts only the active native page in the unified flow and unmounts on switch/hide", async () => {
  const { rerender } = render(<DictionaryModal {...props} />);
  await screen.findByTestId("linked-native-view");
  const first = nativePage();
  expect(first.installationId).toBe("one");
  expect(first.documentId).toBe("onedoc");
  expect(first).not.toHaveProperty("html");
  const scroll = screen.getByTestId("dictionary-modal-scroll");
  expect(within(scroll).getByTestId("linked-native-view")).toBeTruthy();
  expect(scroll.props.removeClippedSubviews).toBe(false);
  expect(screen.getByTestId("dictionary-modal-title")).toHaveTextContent("US");
  expect(screen.queryByLabelText("Play pronunciation for US")).toBeNull();
  fireEvent.press(screen.getByRole("tab", { name: "two" }));
  const second = nativePage();
  expect(second.installationId).toBe("two");
  expect(second.pageId).not.toBe(first.pageId);
  expect(mockUnmount).toHaveBeenCalledWith(first.pageId);
  expect(
    screen.queryAllByTestId("linked-native-view", {
      includeHiddenElements: true,
    }),
  ).toHaveLength(1);
  // A late callback from the old page cannot close or navigate the new one.
  nativeEvent({ type: "ready", pageId: second.pageId });
  nativeEvent({ type: "retired", pageId: first.pageId });
  nativeEvent({ type: "entry", pageId: first.pageId, term: "Wrong" });
  expect(props.onClose).not.toHaveBeenCalled();
  expect(props.onLookupTerm).not.toHaveBeenCalled();
  rerender(<DictionaryModal {...props} visible={false} />);
  expect(mockUnmount).toHaveBeenCalledWith(second.pageId);
  expect(
    screen.queryAllByTestId("linked-native-view", {
      includeHiddenElements: true,
    }),
  ).toHaveLength(0);
  // No JS document read/sanitizer/publish/close round trips remain.
  expect(mockRequest).not.toHaveBeenCalled();
});
it("keeps explanation, tabs and every source in the same scroll flow while retiring native pages", async () => {
  const inspectorData = {
    ...props.inspectorData,
    lookupPolicy: "selected-online",
    sources: [
      ...props.inspectorData.sources,
      {
        sourceId: "online",
        displayName: "Online",
        found: true,
        entries: [
          { headword: "US", senses: [{ definition: "Online definition" }] },
        ],
      },
    ],
  };
  const { rerender } = render(
    <DictionaryModal
      {...props}
      inspectorData={inspectorData}
      contextExplanation="Full context explanation"
    />,
  );
  await screen.findByTestId("linked-native-view");
  const first = nativePage();
  const scroll = screen.getByTestId("dictionary-modal-scroll");
  fireEvent(scroll, "layout", { nativeEvent: { layout: { height: 500 } } });
  fireEvent(screen.getByTestId("dictionary-tabs-flow"), "layout", {
    nativeEvent: { layout: { height: 52 } },
  });
  expect(within(scroll).getByText("Full context explanation")).toBeTruthy();
  expect(within(scroll).getByRole("tab", { name: "Online" })).toBeTruthy();
  expect(screen.queryByTestId("dictionary-context-scroll")).toBeNull();
  // The explanation precedes the sticky-on-scroll tabs, not a second pane.
  const tree = JSON.stringify(screen.toJSON());
  expect(tree.indexOf("Full context explanation")).toBeLessThan(
    tree.indexOf('"accessibilityRole":"tablist"'),
  );
  nativeEvent({ type: "scroll", pageId: first.pageId, offset: 84 });
  fireEvent.press(screen.getByRole("tab", { name: "Online" }));
  expect(screen.getByTestId("dictionary-modal-scroll")).toBe(scroll);
  expect(within(scroll).getByText("Full context explanation")).toBeTruthy();
  expect(within(scroll).getByText("Online definition")).toBeTruthy();
  // Even a short structured result lets the entire explanation scroll away.
  expect(screen.getByTestId("dictionary-tab-body-source:online")).toHaveStyle({
    minHeight: 448,
  });
  expect(mockUnmount).toHaveBeenCalledWith(first.pageId);
  fireEvent.press(screen.getByRole("tab", { name: "one" }));
  const second = nativePage();
  expect(second.documentId).toBe(first.documentId);
  expect(second.pageId).not.toBe(first.pageId);
  expect(screen.getByTestId("linked-native-view").props.scrollOffset).toBe(84);
  rerender(
    <DictionaryModal
      {...props}
      visible={false}
      inspectorData={inspectorData}
    />,
  );
  rerender(<DictionaryModal {...props} inspectorData={inspectorData} />);
  expect(nativePage().pageId).not.toBe(second.pageId);
  expect(mockRequest).not.toHaveBeenCalled();
});
it("bounds the native page by available content space and resizes without replacing it", () => {
  render(<DictionaryModal {...props} />);
  const first = nativePage();
  fireEvent(screen.getByTestId("dictionary-tabs-flow"), "layout", {
    nativeEvent: { layout: { height: 52 } },
  });
  const resize = (height: number) =>
    fireEvent(screen.getByTestId("dictionary-modal-scroll"), "layout", {
      nativeEvent: { layout: { height } },
    });
  resize(500);
  expect(screen.getByTestId("dictionary-native-viewport")).toHaveStyle({
    height: 448,
  });
  // The keyboard changes the content region, not the publisher document size.
  resize(260);
  expect(screen.getByTestId("dictionary-native-viewport")).toHaveStyle({
    height: 208,
  });
  expect(nativePage().pageId).toBe(first.pageId);
  expect(mockUnmount).not.toHaveBeenCalled();
});

it("follows a cross-reference in one tap within the linked source", async () => {
  const destination = {
    source: { origin: "device" as const, installationId: "one" },
    revision: "r1",
    status: "found" as const,
  };
  mockRequest
    .mockResolvedValueOnce({
      status: "ok",
      data: {
        ...destination,
        body: {
          kind: "html",
          documents: Array.from({ length: 8 }, (_, index) => ({
            documentId: `adoc-${index}`,
            headword: "A",
          })),
          total: 9,
          nextOffset: 8,
        },
      },
    })
    .mockResolvedValueOnce({
      status: "ok",
      data: {
        ...destination,
        body: {
          kind: "html",
          documents: [{ documentId: "adoc-8", headword: "A" }],
          total: 9,
        },
      },
    });
  render(<DictionaryModal {...props} />);
  const { pageId } = nativePage();
  nativeEvent({ type: "ready", pageId });
  await act(async () => nativeEvent({ type: "entry", pageId, term: "A" }));
  expect(nativePage().documentId).toBe("adoc-0");
  expect(screen.queryByRole("button", { name: "Look up A" })).toBeNull();
  expect(props.onLookupTerm).not.toHaveBeenCalled();
  expect(mockRequest).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      operation: "lookup",
      installationId: "one",
      query: "A",
      offset: 0,
    }),
  );
  await act(async () => {
    fireEvent.press(screen.getByRole("button", { name: "Next entries" }));
  });
  expect(nativePage().documentId).toBe("adoc-8");
  expect(mockRequest).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ query: "A", offset: 8 }),
  );
});

it("keeps the current entry and shows a notice when a link has no destination", async () => {
  mockRequest.mockResolvedValueOnce({
    status: "ok",
    data: {
      source: { origin: "device", installationId: "one" },
      revision: "r1",
      status: "not-found",
    },
  });
  const { unmount } = render(<DictionaryModal {...props} />);
  const { pageId } = nativePage();
  nativeEvent({ type: "ready", pageId });
  await act(async () =>
    nativeEvent({ type: "entry", pageId, term: "Missing" }),
  );
  expect(nativePage().pageId).toBe(pageId);
  expect(getActiveNativeNotice()?.message).toEqual({
    id: "dictionary:lookup.noMatch",
  });
  unmount();
  expect(getActiveNativeNotice()).toBeNull();
});
it("keeps a ready entry usable when pronunciation reports an optional media failure", async () => {
  render(<DictionaryModal {...props} />);
  await screen.findByTestId("linked-native-view");
  const page = nativePage();
  nativeEvent({ type: "ready", pageId: page.pageId });
  nativeEvent({
    type: "asset-error",
    pageId: page.pageId,
    code: "unsupported",
  });
  expect(nativePage().pageId).toBe(page.pageId);
  expect(mockUnmount).not.toHaveBeenCalled();
  expect(screen.queryByText("Couldn't load definitions.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByTestId("linked-native-view")).toBeTruthy();
});
it("retries with a new page identity but the same response evidence and handles retirement", async () => {
  let finishFirst!: (ok: boolean) => void;
  const onMeaningExposure = jest
    .fn()
    .mockResolvedValue(true)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishFirst = resolve;
        }),
    );
  render(
    <DictionaryModal
      {...props}
      meaningExposureKey="attempt-1"
      onMeaningExposure={onMeaningExposure}
    />,
  );
  await screen.findByTestId("linked-native-view", {
    includeHiddenElements: true,
  });
  const first = nativePage();
  expect(onMeaningExposure).not.toHaveBeenCalled();
  nativeEvent({ type: "ready", pageId: first.pageId });
  expect(onMeaningExposure).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("linked-native-view")).toBeNull();
  nativeEvent({ type: "entry", pageId: first.pageId, term: "A" });
  expect(mockRequest).not.toHaveBeenCalled();
  nativeEvent({ type: "error", pageId: first.pageId, code: "read-failed" });
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  const second = nativePage();
  expect(second.pageId).not.toBe(first.pageId);
  expect(mockUnmount).toHaveBeenCalledWith(first.pageId);
  await act(async () => finishFirst(true));
  expect(screen.queryByTestId("linked-native-view")).toBeNull();
  nativeEvent({ type: "ready", pageId: first.pageId });
  expect(onMeaningExposure).toHaveBeenCalledTimes(1);
  await act(async () => nativeEvent({ type: "ready", pageId: second.pageId }));
  expect(onMeaningExposure).toHaveBeenCalledTimes(2);
  expect(onMeaningExposure.mock.calls[1][3]).toBe(
    onMeaningExposure.mock.calls[0][3],
  );
  expect(onMeaningExposure.mock.calls[1][3]).toMatch(/^[a-f0-9-]{36}$/);
  expect(screen.getByTestId("linked-native-view")).toBeTruthy();
  expect(props.onClose).not.toHaveBeenCalled();
  nativeEvent({ type: "retired", pageId: second.pageId });
  expect(props.onClose).toHaveBeenCalledTimes(1);
});
