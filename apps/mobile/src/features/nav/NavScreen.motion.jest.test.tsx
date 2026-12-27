import React from "react";
import { AppState, ScrollView, View } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import {
  renderWithProviders as render,
  setupUser,
} from "../../test/renderWithProviders";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { withTiming } from "react-native-reanimated";

import NavScreen from "./screens/NavScreen";

let mockFocused = true;
let mockAdmission = { scope: "account-a", epoch: 1 };
const mockAdmissionListeners = new Set<() => void>();
let mockFinishTiming = false;
const mockPush = jest.fn();
const mockHideItem = jest.fn();
let mockIncludeBooks = false;
const mockRefetch = jest.fn();
const mockCardMount = jest.fn();
const mockCardUnmount = jest.fn();
const mockDashboardRead = jest.fn();
let mockTokenListener: ((token: string | null) => void) | undefined;
const mockAnimatedStyles: Array<
  () => { opacity?: number; transform?: Array<{ translateY: number }> }
> = [];

// Keep the real entrance effects/style updater, but hold the native animation
// clock at its first frame. This checks focus-driven motion, not native paint.
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: <T,>(initial: T) => {
    const { useRef } = require("react");
    return useRef({
      value: initial,
      get() {
        return this.value;
      },
      set(value: T) {
        this.value = value;
      },
    }).current;
  },
  useAnimatedStyle: (updater: () => unknown) => {
    mockAnimatedStyles.push(updater as never);
    return updater();
  },
  withTiming: jest.fn((target: number) => (mockFinishTiming ? target : 0)),
  cancelAnimation: jest.fn(),
}));

// This suite owns retained dashboard entrance, not the pull recognizer/ring.
// Their release semantics are covered by useHomeLookupPull and device runs.
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("../../components/PullProgressAffordance", () => ({
  PullProgressAffordance: ({ children }: { children: React.ReactNode }) =>
    children,
}));
jest.mock("expo-router", () => ({
  useIsFocused: () => true,
  usePathname: () => "/nav",
  useRouter: () => ({ push: mockPush }),
  useLocalSearchParams: () => ({}),
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = require("react");
    useEffect(
      () => (mockFocused ? effect() : undefined),
      [effect, mockFocused],
    );
  },
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "test-account",
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({
    getAdmission: () => mockAdmission,
    subscribe: (listener: () => void) => {
      mockAdmissionListeners.add(listener);
      return () => mockAdmissionListeners.delete(listener);
    },
  }),
}));
jest.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://backend.test",
}));
jest.mock("@noquitlingo/api", () => ({
  authService: {
    getAccessToken: jest.fn().mockResolvedValue(null),
    captureRuntimeGuard: () => () => true,
    subscribeAccessToken: (listener: (token: string | null) => void) => {
      mockTokenListener = listener;
      return () => {
        mockTokenListener = undefined;
      };
    },
  },
}));
jest.mock("@noquitlingo/shared", () => ({
  hideContinueItem: (item: unknown) => mockHideItem(item),
  applyEpubNextChapterHandoff: (_record: unknown, item: unknown) => item,
  groupEpubContinueItems: (_records: unknown[], items: unknown[]) => items,
  getContinueDisplayText: (record: {
    title: string;
    chapter_title?: string;
  }) => ({
    title: record.chapter_title ?? record.title,
    subtitle: "Continue listening",
  }),
  useStablePreviewSources: ({
    sources,
  }: {
    sources: Record<string, unknown[]>;
  }) => sources,
  useContentUploadShelfRefresh: () => undefined,
  useNavigationReadModel: () => mockNavigationReadModel(),
}));
// Saved-query warming has its own storage/idle tests; this suite isolates motion.
jest.mock("./SavedTabQueriesWarmup", () => ({
  SavedTabQueriesWarmup: () => null,
}));
jest.mock("../audiobook/startAudiobookListening", () => ({
  startAudiobookListening: jest.fn(),
}));
jest.mock("../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    getSnapshot: () => ({ activeBookId: null, playbackRate: 1 }),
    resume: jest.fn(),
  },
}));
jest.mock("../../lib/mobileHaptics", () => ({ playMobileHaptic: jest.fn() }));
jest.mock("../../hooks/useFeatureEnabled", () => ({
  useBetaFeaturesEnabled: () => true,
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: jest.fn(),
}));
jest.mock("../../utils/analyticsTracker", () => ({
  trackEvent: jest.fn(),
  trackScreenView: jest.fn(),
}));
jest.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
  getMobileActionFailureFeedback: jest.fn(),
}));
function mockNavigationReadModel() {
  const continueData = [
    ...(mockIncludeBooks
      ? ["Alice", "Emma"].map((title, index) => ({
          id: `book-${index}`,
          source_type: "epub",
          source_card_id: `epub:${title}`,
          source_id: `epub:${title}@u8:0`,
          content_id: title,
          title: index === 0 ? "Alice in Wonderland" : title,
          chapter_title: title,
          mode: index === 0 ? "reading" : "sentence_study",
          path: `/${index === 0 ? "reading" : "sentence-study"}?source_id=epub:${title}@u8:0`,
        }))
      : []),
    {
      id: "podcast:42",
      source_type: "podcast",
      content_id: "42",
      source_id: "podcast:7",
      mode: "podcast_normal",
      title: "Current episode",
      path: "/podcast/player?id=42",
    },
    ...(mockIncludeBooks
      ? ["pdf", "comic"].map((kind) => ({
          id: `${kind}:pages`,
          source_type: kind,
          content_id: "pages",
          source_id: `${kind}:pages:0`,
          mode: "visual_reading",
          title: `${kind} pages`,
          path: `/${kind}/pages`,
        }))
      : []),
  ];
  const summary = {
    collections: {
      reading: { count: 1, previews: [] },
      podcast: { count: 1, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  };
  const section = (value?: unknown) => ({
    value,
    error: null,
    isLoading: false,
    isRefreshing: false,
  });
  mockDashboardRead();
  return {
    data: {
      continued: section({ items: continueData }),
      summary: section(summary),
    },
    actions: {
      refresh: mockRefetch,
      revalidate: mockRefetch,
      refreshContinue: mockRefetch,
      refreshSummary: mockRefetch,
    },
  };
}
jest.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  BookOpen: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  Download: () => null,
  RefreshCw: () => null,
  FileText: () => null,
  Headphones: () => null,
  ListMusic: () => null,
  Radio: () => null,
  Search: () => null,
  Settings: () => null,
  Subtitles: () => null,
  Target: () => null,
  X: () => null,
}));
jest.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
jest.mock("../../components/nav/NavCards", () => ({
  CoverCard: () => null,
  NoHistoryTaskHero: () => null,
}));
jest.mock("../ai-consent/useAiConsent", () => ({
  useAiConsent: () => ({ data: null }),
}));
jest.mock("./components/HomeSetupGuide", () => ({
  HomeSetupGuide: () => null,
}));
jest.mock("./components/NavHomeSkeleton", () => ({
  NavHomeLoadingSkeleton: () => null,
  NavHomeCollectionLoadingSkeleton: () => null,
}));
jest.mock("./components/HomeCollectionRail", () => ({
  HomeCollectionRail: () => null,
}));
jest.mock("./stackedContinueCard", () => ({
  ...jest.requireActual("./stackedContinueCard"),
  ContinueCardCopyMobile: ({ item }: { item: { title: string } }) => {
    const { Text } = require("react-native");
    return <Text>{item.title}</Text>;
  },
  StackedContinueCardMobile: () => {
    const { useEffect } = require("react");
    useEffect(() => {
      mockCardMount();
      return mockCardUnmount;
    }, []);
    return null;
  },
}));

const originalAppState = AppState.currentState;
let client: QueryClient;

beforeEach(() => {
  jest.clearAllMocks();
  mockFocused = true;
  mockIncludeBooks = false;
  mockAdmission = { scope: "account-a", epoch: 1 };
  mockAdmissionListeners.clear();
  mockFinishTiming = false;
  mockAnimatedStyles.length = 0;
  AppState.currentState = "active";
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  client.clear();
  AppState.currentState = originalAppState;
});

function home() {
  return (
    <QueryClientProvider client={client}>
      <NavScreen />
    </QueryClientProvider>
  );
}

function expectStationaryHome() {
  expect(screen.getByText("Continue learning")).toBeVisible();
  expect(screen.getByTestId("mobile-home-collections")).toBeVisible();
  for (const updater of mockAnimatedStyles) {
    const style = updater();
    expect(style.opacity ?? 1).toBe(1);
    for (const transform of style.transform ?? []) {
      expect(transform.translateY).toBe(0);
    }
  }
  expect(withTiming).not.toHaveBeenCalled();
}

it("does not rebuild the dashboard for image token refreshes", async () => {
  render(home());
  await act(async () => {});
  mockDashboardRead.mockClear();
  await act(async () => {
    mockTokenListener?.("refreshed-token");
  });
  expect(mockDashboardRead).not.toHaveBeenCalled();
  expect(screen.getByText("Current episode")).toBeVisible();
});

it("retires retained Home state on an admission epoch change, even for A -> B -> A", async () => {
  render(home());
  await act(async () => {});
  const homeScroll = screen.getByTestId("mobile-home-scroll");
  act(() => {
    mockAdmission = { scope: "account-b", epoch: 2 };
    mockAdmissionListeners.forEach((listener) => listener());
    mockAdmission = { scope: "account-a", epoch: 3 };
    mockAdmissionListeners.forEach((listener) => listener());
  });
  expect(screen.getByTestId("mobile-home-scroll")).not.toBe(homeScroll);
  expect(mockCardMount).toHaveBeenCalledTimes(2);
  expect(mockCardUnmount).toHaveBeenCalledTimes(1);
});

it("has no visible lookup button and retains a screen-reader lookup action", async () => {
  render(home());
  await act(async () => {});
  expect(screen.queryByTestId("mobile-home-lookup")).toBeNull();
  fireEvent(screen.getByText("Continue learning"), "accessibilityAction", {
    nativeEvent: { actionName: "lookup" },
  });
  expect(mockPush).toHaveBeenCalledWith("/dictionary");
});

describe("Continue cover actions", () => {
  const book = (name: string) => screen.getByRole("button", { name });
  const hideAlice = "Hide Alice in Wonderland from Continue learning";
  const touch = (pageX = 10) => ({
    persist: () => undefined,
    stopPropagation: () => undefined,
    currentTarget: { measure: () => undefined },
    nativeEvent: { pageX, pageY: 10, touches: [] },
  });
  const start = (title: string) => {
    const card = book(title);
    fireEvent(card, "responderGrant", touch());
    fireEvent(card, "touchStart", touch());
    return card;
  };

  beforeEach(async () => {
    jest.useFakeTimers();
    mockIncludeBooks = true;
    render(home());
    await act(async () => {});
  });
  afterEach(() => jest.useRealTimers());

  it("opens on a tap, but a 500 ms hold leaves a separate hide action on release", async () => {
    const user = setupUser();
    await user.press(book("Alice"));
    expect(mockPush).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\/reading\/epub%3AAlice%40u8%3A0\?resume=1&resume_nonce=/,
      ),
    );
    mockPush.mockClear();
    const card = start("Alice");
    act(() => jest.advanceTimersByTime(499));
    expect(screen.queryByLabelText(hideAlice)).toBeNull();
    expect(playMobileHaptic).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(book(hideAlice)).toBeVisible();
    expect(playMobileHaptic).toHaveBeenCalledWith("gesture");
    fireEvent(card, "responderRelease", touch());
    expect(mockHideItem).not.toHaveBeenCalled();
    await user.press(book(hideAlice));
    expect(mockHideItem).toHaveBeenCalledTimes(1);
    expect(mockHideItem).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: "epub:Alice@u8:0" }),
    );
    expect(playMobileHaptic).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText(hideAlice)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("cancels pending holds and taps on travel or scrolling either rail or page", () => {
    for (const target of [
      "move",
      "mobile-home-continue-rail",
      "mobile-home-scroll",
    ]) {
      const card = start("Alice");
      if (target === "move") fireEvent(card, "responderMove", touch(28));
      else fireEvent(screen.getByTestId(target), "scrollBeginDrag");
      act(() => jest.advanceTimersByTime(550));
      fireEvent(card, "responderRelease", touch(28));
      expect(screen.queryByLabelText(hideAlice)).toBeNull();
    }
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockHideItem).not.toHaveBeenCalled();
    expect(playMobileHaptic).not.toHaveBeenCalled();
  });

  it("moves the action between books and dismisses it on outside touch", async () => {
    const user = setupUser();
    await user.longPress(book("Alice"));
    expect(book(hideAlice)).toBeVisible();
    await user.longPress(book("Emma"));
    expect(screen.queryByLabelText(hideAlice)).toBeNull();
    expect(book("Hide Emma from Continue learning")).toBeVisible();
    fireEvent(screen.getByTestId("mobile-home-scroll"), "touchStart", touch());
    expect(screen.queryByLabelText(/^Hide /)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it.each([
    ["Current episode", "podcast:42"],
    ["pdf pages", "pdf:pages"],
    ["comic pages", "comic:pages"],
  ])(
    "reveals hide with one haptic and no navigation for %s",
    async (title, id) => {
      const user = setupUser();
      await user.longPress(book(title));
      expect(playMobileHaptic).toHaveBeenCalledTimes(1);
      expect(playMobileHaptic).toHaveBeenCalledWith("gesture");
      expect(mockHideItem).not.toHaveBeenCalled();
      await user.press(book(`Hide ${title} from Continue learning`));
      expect(mockHideItem).toHaveBeenCalledWith(
        expect.objectContaining({ id }),
      );
      expect(mockPush).not.toHaveBeenCalled();
    },
  );

  it("scrolls only the clipped part of a held cover into view", async () => {
    // The native Jest preset has no layout and omits View's DOM measurements.
    jest.mocked(ScrollView.prototype.getNativeScrollRef).mockReturnValueOnce({
      scrollLeft: 40,
      getBoundingClientRect: () => ({ left: 16, right: 336 }),
    } as View);
    Object.assign(View.prototype, {
      getBoundingClientRect: () => ({ left: 220, right: 380 }),
    });
    try {
      await setupUser().longPress(book("pdf pages"));
      expect(ScrollView.prototype.scrollTo).toHaveBeenCalledWith(
        expect.objectContaining({ x: 84 }),
      );
      expect(book("Hide pdf pages from Continue learning")).toBeVisible();
    } finally {
      Reflect.deleteProperty(View.prototype, "getBoundingClientRect");
    }
  });

  it("exposes a separate keyboard target on focus and dismisses it on escape", () => {
    fireEvent(book("Alice"), "focus");
    fireEvent(book(hideAlice), "accessibilityEscape");
    expect(screen.queryByLabelText(hideAlice)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockHideItem).not.toHaveBeenCalled();
  });

  it("supports the accessible hide action and reports failure without opening", async () => {
    mockHideItem.mockRejectedValueOnce(new Error("private storage failure"));
    await act(async () => {
      fireEvent(book("Emma"), "accessibilityAction", {
        nativeEvent: { actionName: "hide" },
      });
    });
    expect(mockHideItem).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: "epub:Emma@u8:0" }),
    );
    expect(showNativeNotice).toHaveBeenCalledWith({
      message: "Couldn’t hide the book. Try again.",
      tone: "warning",
    });
    expect(book("Emma")).toBeVisible();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

it("shows Home at its resting position and opacity on first entry", async () => {
  render(home());
  await act(async () => {});
  expectStationaryHome();
});

it("keeps Home stationary on repeated tab returns without remounting cards", async () => {
  // Complete any initial entrance so this test isolates returning from a tab.
  mockFinishTiming = true;
  const { rerender } = render(home());
  await act(async () => {});
  jest.mocked(withTiming).mockClear();
  mockFinishTiming = false;

  for (let visit = 0; visit < 3; visit += 1) {
    mockFocused = false;
    rerender(home());
    mockFocused = true;
    rerender(home());
    await act(async () => {});
    expectStationaryHome();
  }

  expect(screen.getByText("Current episode")).toBeVisible();
  expect(mockCardMount).toHaveBeenCalledTimes(1);
  expect(mockCardUnmount).not.toHaveBeenCalled();
});
