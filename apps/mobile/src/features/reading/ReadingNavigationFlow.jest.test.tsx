import React, { useEffect } from "react";
import { AppState, Pressable, Text } from "react-native";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native";
import { authService } from "@lumoralingo/api";
import {
  normalizeArticleDetail,
  useCachedArticleReader,
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  type ReadingNavigationIntent,
} from "@lumoralingo/shared/client-cache";
import ReadingLayout from "../../../app/reading/_layout";
import { ReadingCacheBoundary } from "./ReadingCacheBoundary";
import { useReadingNavigationFlow } from "./ReadingNavigationFlow";
import { buildReadingArticleRoute } from "./readingEntryRoute";

type Params = {
  id?: string;
  review_mode?: string;
  review_item_id?: string;
  resume?: string;
  resume_nonce?: string;
};
const previous = "epub:book@u8:2";
const current = "epub:book@u8:7";
const next = "epub:book@u8:14";
const jump = "epub:book@u8:23";
const revision = "a".repeat(64);
const scope = createCacheScope("https://reader.test", "account-a");
const toc = [
  { id: "previous", title: "Previous", source_id: previous },
  {
    id: "part",
    title: "Part",
    children: [
      { id: "current", title: "Current", source_id: current },
      { id: "duplicate", title: "Same logical unit", source_id: current },
      { id: "unmapped", title: "Not navigable" },
      { id: "next", title: "Next", source_id: next },
    ],
  },
  { id: "jump", title: "Jump", source_id: jump },
];
let mockCache: ClientReadCache;
let mockParams: Params;
let mockFocused: boolean;
let mockReader: Parameters<
  ReturnType<typeof useReadingNavigationFlow>["prepareChapterNavigation"]
>[0]["reader"];
let mockSettled: boolean;
let mockChapterFocused: boolean;
const mockBlurListeners = new Set<() => void>();
const mockAppListeners = new Set<(state: string) => void>();
const mockNavigation = { isFocused: () => mockFocused };
const mockReplace = jest.fn();
const mockUnmount = jest.fn();
let mockFlow: ReturnType<typeof useReadingNavigationFlow>;

jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared"),
  // Inspect the demand boundary's inputs without starting a reader/network.
  // Intent creation/consumption and the layout/context are real.
  useCachedArticleReader: jest.fn(() => mockReader),
}));
jest.mock("expo-router", () => ({
  useNavigation: () => mockNavigation,
  useGlobalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => () => void) => {
    const React = jest.requireActual("react");
    React.useEffect(() => {
      const blur = effect();
      mockBlurListeners.add(blur);
      return () => {
        mockBlurListeners.delete(blur);
        blur();
      };
    }, [effect]);
  },
  Stack: () => <MockChapter key={JSON.stringify(mockParams)} />,
}));

function MockChapter() {
  mockFlow = useReadingNavigationFlow();
  const sourceId = mockParams.id ?? "";
  const review = mockParams.review_mode === "content_review";
  useEffect(() => () => mockUnmount(sourceId), [sourceId]);
  return (
    <>
      <Text testID="handoff-target">
        {mockFlow.handoff?.targetSourceId ?? "none"}
      </Text>
      {[next, previous, jump, current].map((targetSourceId) => (
        <Pressable
          key={targetSourceId}
          accessibilityRole="button"
          accessibilityLabel={targetSourceId}
          onPress={() => {
            mockFlow.prepareChapterNavigation({
              targetSourceId,
              reader: mockReader,
              tocItems: toc,
              isReviewMode: review,
              isFocused: mockChapterFocused,
              isSettled: mockSettled,
            });
            mockReplace(
              buildReadingArticleRoute(targetSourceId, "Book title", {
                markerModeEnabled: true,
              }),
            );
          }}
        />
      ))}
      {sourceId ? (
        <ReadingCacheBoundary
          sourceId={sourceId}
          trackingOwner={review ? "review" : "reading"}
          isResumeEntry={
            mockParams.resume === "1" || Boolean(mockParams.resume_nonce)
          }
          includeCollocationBootstrap={false}
          onBack={jest.fn()}
        >
          {() => <Text>Reading {sourceId}</Text>}
        </ReadingCacheBoundary>
      ) : null}
    </>
  );
}

const readerInput = () => {
  const calls = jest.mocked(useCachedArticleReader).mock.calls;
  return calls[calls.length - 1]?.[1];
};
const take = (intent: ReadingNavigationIntent | undefined, sourceId = next) =>
  intent?.take(sourceId, new AbortController().signal);
const press = (sourceId = next) =>
  fireEvent.press(screen.getByRole("button", { name: sourceId }));
function mount() {
  const view = render(<ReadingLayout />);
  return {
    ...view,
    replace(params: Params) {
      mockParams = params;
      view.rerender(<ReadingLayout />);
    },
  };
}
function appState(state: string) {
  act(() => {
    Object.defineProperty(AppState, "currentState", {
      value: state,
      configurable: true,
    });
    mockAppListeners.forEach((listener) => listener(state));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(scope);
  authService.setSessionScope(scope);
  mockParams = { id: current };
  mockFocused = true;
  mockChapterFocused = true;
  mockSettled = true;
  mockReader = {
    article: normalizeArticleDetail({
      source_id: current,
      source_type: "epub",
      metadata: { artifact_key: revision },
      // The bootstrap neighbor is deliberately not the TOC successor.
      reader_bootstrap: { navigation: { next: { source_id: jump } } },
    }),
    stateReady: true,
    learningStateReady: true,
    isLoading: false,
    isFetching: false,
    errorDescriptor: null,
  };
  appState("active");
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      mockAppListeners.add(listener);
      return {
        remove: () => {
          mockAppListeners.delete(listener);
        },
      };
    });
});
afterEach(async () => {
  await cleanupAsync();
  mockCache.dispose();
  authService.setSessionScope(null);
  jest.restoreAllMocks();
  jest.useRealTimers();
  expect(mockAppListeners.size).toBe(0);
  expect(mockBlurListeners.size).toBe(0);
});

describe("flow-scoped Mobile forward Reading navigation", () => {
  it.each([
    { id: current },
    { id: current, resume: "1" },
    { id: current, resume_nonce: "existing-resume-command" },
    { id: current, review_mode: "content_review", review_item_id: "9" },
  ])(
    "does not create an intent, prefetch timer or cache read on entry: %j",
    (params) => {
      jest.useFakeTimers();
      const read = jest.spyOn(mockCache, "read");
      const prefetch = jest.spyOn(mockCache, "prefetch");
      mockParams = params;
      mount();
      expect(readerInput()?.navigationIntent).toBeUndefined();
      expect(mockFlow.handoff).toBeNull();
      act(() => jest.advanceTimersByTime(10_000));
      expect(jest.getTimerCount()).toBe(0);
      expect(read).not.toHaveBeenCalled();
      expect(prefetch).not.toHaveBeenCalled();
    },
  );

  it("hands off the logical TOC successor across child replacement without a standalone read", () => {
    const read = jest.spyOn(mockCache, "read");
    const prefetch = jest.spyOn(mockCache, "prefetch");
    const view = mount();
    press();
    const intent = mockFlow.handoff?.intent;
    expect(intent).toBeDefined();
    expect(readerInput()?.navigationIntent).toBeUndefined();
    expect(mockReplace).toHaveBeenCalledWith(
      `/reading/${encodeURIComponent(next)}?source_title=Book%20title&marker_mode=enabled`,
    );
    expect(read).not.toHaveBeenCalled();
    expect(prefetch).not.toHaveBeenCalled();
    mockChapterFocused = false; // Outgoing chapter blur is not layout blur.
    view.replace({ id: next });
    expect(mockUnmount).toHaveBeenCalledWith(current);
    expect(readerInput()?.navigationIntent).toBe(intent);
    expect(take(intent)).toEqual({
      previousSourceId: current,
      previousRevision: revision,
    });
    expect(take(intent)).toBeUndefined();
    view.replace({ id: previous });
    view.replace({ id: next });
    expect(readerInput()?.navigationIntent).toBeUndefined();
  });

  it("can navigate forward after a resumed chapter without making resume itself an intent", () => {
    mockParams = { id: current, resume: "1", resume_nonce: "existing-command" };
    const view = mount();
    expect(mockFlow.handoff).toBeNull();
    press();
    const intent = mockFlow.handoff?.intent;
    view.replace({ id: next });
    expect(readerInput()?.navigationIntent).toBe(intent);
    expect(take(intent)).toEqual({
      previousSourceId: current,
      previousRevision: revision,
    });
  });

  it("retires a pending next navigation when a new resume command targets the outgoing chapter", () => {
    mockParams = { id: current, resume: "1", resume_nonce: "first" };
    const view = mount();
    press();
    const intent = mockFlow.handoff?.intent;
    view.replace({ id: current, resume: "1", resume_nonce: "second" });
    expect(mockFlow.handoff).toBeNull();
    expect(take(intent)).toBeUndefined();
  });

  it("does not infer the next unit from IDs or the bootstrap neighbor when the current unit is absent from the TOC", () => {
    mockReader.article!.source_id = "epub:book@u8:13";
    mount();
    press();
    expect(mockFlow.handoff).toBeNull();
  });

  it.each(["background", "inactive", "layout-blurred"])(
    "refuses a new handoff while %s",
    (state) => {
      mount();
      if (state === "layout-blurred") mockFocused = false;
      else appState(state);
      press();
      expect(mockFlow.handoff).toBeNull();
    },
  );

  it.each([previous, jump, current])(
    "retires pending evidence for non-next navigation: %s",
    (target) => {
      mount();
      press();
      const intent = mockFlow.handoff?.intent;
      press(target);
      expect(mockFlow.handoff).toBeNull();
      expect(take(intent)).toBeUndefined();
    },
  );

  it.each([
    "review",
    "unfocused",
    "unsettled",
    "loading",
    "refreshing",
    "not-ready",
    "not-live",
    "error",
    "non-epub",
  ])(
    "does not create a handoff for an ineligible current reader: %s",
    (condition) => {
      if (condition === "review")
        mockParams = {
          id: current,
          review_mode: "content_review",
          review_item_id: "9",
        };
      if (condition === "unfocused") mockChapterFocused = false;
      if (condition === "unsettled") mockSettled = false;
      if (condition === "loading") mockReader.isLoading = true;
      if (condition === "refreshing") mockReader.isFetching = true;
      if (condition === "not-ready") mockReader.stateReady = false;
      if (condition === "not-live") mockReader.learningStateReady = false;
      if (condition === "error")
        mockReader.errorDescriptor = { id: "reading:errors.loadFailed" };
      if (condition === "non-epub")
        mockReader.article!.source_type = "plain_text";
      mount();
      press();
      expect(mockFlow.handoff).toBeNull();
    },
  );

  it.each([undefined, "short", ` ${revision}`, revision.toUpperCase(), 123])(
    "requires the exact artifact revision: %s",
    (value) => {
      mockReader.article!.metadata.artifact_key = value;
      mount();
      press();
      expect(mockFlow.handoff).toBeNull();
    },
  );

  it("uses the canonical article source and the core revision fallback, never the route alias", () => {
    mockParams = { id: "epub:old-filename.epub:1" };
    delete mockReader.article!.metadata.artifact_key;
    Object.assign(mockReader.article!, { core_revision: revision });
    mount();
    press();
    expect(take(mockFlow.handoff?.intent)).toEqual({
      previousSourceId: current,
      previousRevision: revision,
    });
  });

  it.each(["inactive", "background"])(
    "irreversibly retires on app %s",
    (state) => {
      mount();
      press();
      const intent = mockFlow.handoff?.intent;
      appState(state);
      appState("active");
      expect(mockFlow.handoff).toBeNull();
      expect(take(intent)).toBeUndefined();
    },
  );

  it("retires immediately on layout blur, even if focus returns before rendering", () => {
    mount();
    press();
    const intent = mockFlow.handoff?.intent;
    act(() => {
      mockFocused = false;
      mockBlurListeners.forEach((blur) => blur());
      mockFocused = true;
    });
    expect(mockFlow.handoff).toBeNull();
    expect(take(intent)).toBeUndefined();
  });

  it("retires on a batched account A-B-A admission transition", () => {
    mount();
    press();
    const intent = mockFlow.handoff?.intent;
    act(() => {
      const b = createCacheScope("https://reader.test", "account-b");
      authService.setSessionScope(b);
      mockCache.setScope(b);
      authService.setSessionScope(scope);
      mockCache.setScope(scope);
    });
    expect(mockFlow.handoff).toBeNull();
    expect(take(intent)).toBeUndefined();
  });

  it("also fences runtime A-B-A before cache admission notifications arrive", () => {
    mount();
    press();
    const intent = mockFlow.handoff?.intent;
    authService.setSessionScope("another-runtime");
    authService.setSessionScope(scope);
    expect(take(intent)).toBeUndefined();
    expect(take(intent)).toBeUndefined();
  });

  it("retires on reading-core invalidation, not unrelated progress refresh", async () => {
    mount();
    press();
    const intent = mockFlow.handoff?.intent;
    await act(async () => {
      await mockCache.refresh(["user-state-preview", "statistics"]);
    });
    expect(mockFlow.handoff?.intent).toBe(intent);
    await act(async () => {
      await mockCache.invalidate(["reading-core"]);
    });
    expect(mockFlow.handoff).toBeNull();
    expect(take(intent)).toBeUndefined();
  });

  it.each([
    { id: jump },
    {}, // Reading index has no demand boundary.
    { id: next, review_mode: "content_review", review_item_id: "9" },
    { id: next, resume: "1" },
    { id: next, resume_nonce: "resume-command" },
  ])("retires rather than consumes a mismatched destination: %j", (params) => {
    const view = mount();
    press();
    const intent = mockFlow.handoff?.intent;
    view.replace(params);
    expect(mockFlow.handoff).toBeNull();
    expect(take(intent)).toBeUndefined();
    view.replace({ id: next });
    expect(readerInput()?.navigationIntent).toBeUndefined();
  });

  it("keeps only the latest navigation and retires on flow unmount", () => {
    const view = mount();
    press();
    const first = mockFlow.handoff?.intent;
    press();
    const second = mockFlow.handoff?.intent;
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(take(first)).toBeUndefined();
    view.unmount();
    expect(take(second)).toBeUndefined();
  });
});
