import "react-native-gesture-handler/jestSetup";
import React from "react";
import { Dimensions, I18nManager, StyleSheet } from "react-native";
import {
  GestureHandlerRootView,
  State,
  PointerType,
  type PanGesture,
} from "react-native-gesture-handler";
import {
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";
import {
  act,
  cleanupAsync,
  fireEvent,
  render as renderNative,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { apiGet, apiPost, authFetch } from "@lumoralingo/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { performanceProfileResource } from "@lumoralingo/shared/client-cache";
import { snapshotLocalResource } from "@lumoralingo/shared/local-data";
import {
  statisticsLocalResource,
  synchronizeStatistics,
} from "@lumoralingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import {
  prepareStatistics,
  statisticsSnapshot,
  statisticsDate,
  statisticsZone,
  statisticsReceiptPage,
} from "../../test/statisticsFixture";
import { createLocaleFormatter } from "@lumoralingo/i18n";
import * as PerformanceWidgets from "./components/PerformanceWidgets";

const mockMeasureRegion = jest.fn();
const mockNativeScrollTo = jest.fn();
let mockPagerPosition: { value: number } | undefined;
const mockWithSpring = jest.fn(
  (
    target: number,
    _config: unknown,
    complete?: (finished: boolean) => void,
  ) => {
    complete?.(true);
    return target;
  },
);
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useReducedMotion: () => false,
  useAnimatedRef: () => {
    const holder = require("react").useRef(null);
    if (!holder.current) {
      const ref = (host?: unknown) => {
        if (host !== undefined) ref.current = host;
        return ref.current;
      };
      ref.current = null as unknown;
      holder.current = ref;
    }
    return holder.current;
  },
  useSharedValue: (value: unknown) => {
    const ref = require("react").useRef({ value });
    if (typeof value === "number") mockPagerPosition ??= ref.current;
    return ref.current;
  },
  useAnimatedScrollHandler: (handlers: {
    onScroll?: (event: unknown) => void;
  }) => {
    const React = require("react");
    const latest = React.useRef(handlers);
    latest.current = handlers;
    return React.useCallback(
      (event: { nativeEvent?: unknown }) =>
        latest.current.onScroll?.(event.nativeEvent ?? event),
      [],
    );
  },
  scrollTo: (
    ref: { current: { props: { testID?: string } } | null },
    x: number,
    y: number,
    animated: boolean,
  ) => mockNativeScrollTo(ref.current?.props.testID, { x, y, animated }),
  withSpring: (...args: Parameters<typeof mockWithSpring>) =>
    mockWithSpring(...args),
  measure: (ref: { current: { props: { testID?: string } } | null }) =>
    mockMeasureRegion(ref.current?.props.testID),
}));

const mockUsePerformanceStats = jest.fn();
// Replacing a mocked result must notify memoized consumers, just as a real
// Query subscription does. Root rerenders alone are not query notifications.
const mockSummaryUpdates = React.createContext<React.ReactNode>(null);
const mockRefetch = jest.fn(async () => undefined);
const mockRouterPush = jest.fn();
const mockFocusEffects: Array<() => void | (() => void)> = [];
let mockFocusActive: boolean | undefined;
const mockFocusActivations = jest.fn();
let mockStatsCache: ClientReadCache;
let fixture: MobileLocalFixture;
let clock: jest.SpyInstance;
const mockWriteAsStringAsync = jest.fn(
  async (_file: string, _contents: string, _options: { encoding: string }) =>
    undefined,
);
const mockShareAsync = jest.fn(
  async (_file: string, _options: { dialogTitle: string; mimeType: string }) =>
    undefined,
);
const mockShowNativeNotice = jest.fn();
const mockShowRefreshNotice = jest.fn();
jest
  .spyOn(Dimensions, "get")
  .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 40, right: 6, bottom: 24, left: 4 }),
}));
jest.mock("react-native-svg", () => ({
  Circle: "Circle",
  Path: "Path",
  Svg: "Svg",
  Defs: "Defs",
  LinearGradient: "LinearGradient",
  Rect: "Rect",
  Stop: "Stop",
}));
jest.mock(
  "lucide-react-native",
  () =>
    new Proxy(
      {},
      { get: (_target, name) => (name === "__esModule" ? true : () => null) },
    ),
);
jest.mock("expo-router", () => ({
  useIsFocused: () => mockFocusActive !== false,
  useRouter: () =>
    require("react").useMemo(() => ({ push: mockRouterPush }), []),
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocusEffects.push(effect);
    jest.requireActual("react").useEffect(() => {
      if (mockFocusActive) {
        mockFocusActivations();
        return effect();
      }
    }, [effect, mockFocusActive]);
  },
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  authService: { captureRuntimeGuard: () => () => true },
  authFetch: async (path: string, options: RequestInit) =>
    Response.json(
      await jest.requireMock("@lumoralingo/api").apiGet(path, options),
    ),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockStatsCache,
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { UTF8: "utf8" },
  writeAsStringAsync: (...args: [string, string, { encoding: string }]) =>
    mockWriteAsStringAsync(...args),
}));
jest.mock("expo-sharing", () => ({
  isAvailableAsync: async () => true,
  shareAsync: (...args: [string, { dialogTitle: string; mimeType: string }]) =>
    mockShareAsync(...args),
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: (...args: unknown[]) => mockShowNativeNotice(...args),
  showRefreshNotice: (...args: unknown[]) => mockShowRefreshNotice(...args),
}));
jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared"),
  usePerformanceStats: (...args: unknown[]) => {
    require("react").useContext(mockSummaryUpdates);
    return { revalidate: mockRefetch, ...mockUsePerformanceStats(...args) };
  },
}));
jest.mock("../../utils/analyticsTracker", () => ({
  trackScreenView: jest.fn(),
}));
import StatsScreen from "../../../app/(tabs)/stats";

const clients: QueryClient[] = [];
function render(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  clients.push(client);
  return renderNative(element, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>
        <mockSummaryUpdates.Provider value={children}>
          <GestureHandlerRootView>{children}</GestureHandlerRootView>
        </mockSummaryUpdates.Provider>
      </QueryClientProvider>
    ),
  });
}
const loadedStats = {
  stats: {
    study_time: { total_minutes: 42 },
    reading_stats: { total_words: 1200, articles_count: 3 },
  },
  profile: {
    clear_rate: 0.8,
    unclear_count: 0,
    vocab_gap_count: 0,
    grammar_gap_count: 0,
    meaning_gap_count: 0,
    collocation_gap_count: 0,
  },
  isLoading: false,
  refetch: mockRefetch,
};
const profile = {
  ...loadedStats.profile,
  total_sentences_studied: 10,
  clear_count: 8,
  unclear_count: 2,
};
const periodLabel = (date: string) =>
  createLocaleFormatter("en-US").formatCalendarDate(date, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
const currentLabel = () => periodLabel(statisticsDate());
async function seed(input: Parameters<typeof statisticsSnapshot>[0] = {}) {
  jest.mocked(apiPost).mockResolvedValue(statisticsSnapshot(input) as never);
  await prepareStatistics(fixture);
}
function realSummary() {
  mockUsePerformanceStats.mockImplementation(
    jest.requireActual("@lumoralingo/shared").usePerformanceStats,
  );
}
async function returnToStats() {
  // These cases leave focus callbacks manual: enter once, then return.
  const effect = mockFocusEffects.at(-1)!;
  effect();
  await act(async () => {
    effect();
  });
}
function resource(granularity: "day" | "week" | "month" = "day") {
  return statisticsLocalResource({
    timezone: statisticsZone(),
    dateKey: statisticsDate(),
    days: granularity === "day" ? 30 : granularity === "week" ? 84 : 365,
    granularity,
  });
}
/** Delay actual SQL reads, not a replacement hook or old HTTP representation. */
function holdLocalRead() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const query = fixture.storage.query.bind(fixture.storage);
  const spy = jest
    .spyOn(fixture.storage, "query")
    .mockImplementation(async (...args) => {
      await held;
      return query(...args);
    });
  return {
    spy,
    release: () => {
      spy.mockRestore();
      release();
    },
  };
}
function swipePeriod(
  translationX: number,
  translationY = 0,
  velocityX = 0,
  state: typeof State.END | typeof State.CANCELLED = State.END,
) {
  act(() => {
    fireGestureHandler<PanGesture>(getByGestureTestId("stats-page-swipe"), [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationX: 0, translationY: 0, velocityX: 0 },
      { state: State.ACTIVE, translationX, translationY, velocityX },
      { state, translationX, translationY, velocityX },
    ]);
  });
}
function touchDown(absoluteX: number, absoluteY: number) {
  const gesture = getByGestureTestId("stats-page-swipe");
  const fail = jest.fn();
  const touch = { id: 0, x: 0, y: 0, absoluteX, absoluteY };
  act(() => {
    gesture.handlers.onTouchesDown!(
      {
        handlerTag: gesture.handlerTag,
        state: State.BEGAN,
        eventType: 1, // RNGH touch-down event.
        pointerType: PointerType.TOUCH,
        numberOfTouches: 1,
        allTouches: [touch],
        changedTouches: [touch],
      },
      {
        handlerTag: gesture.handlerTag,
        begin: jest.fn(),
        activate: jest.fn(),
        end: jest.fn(),
        fail,
      },
    );
  });
  return fail;
}
beforeEach(async () => {
  jest.clearAllMocks();
  mockPagerPosition = undefined;
  mockMeasureRegion.mockReset().mockReturnValue(null);
  clock = jest.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 9, 5, 12));
  mockStatsCache = new ClientReadCache(createMemoryCacheStorage());
  mockStatsCache.setScope(createCacheScope("https://api.test", "account-a"));
  fixture = await createMobileLocalFixture(mockStatsCache);
  jest
    .mocked(apiGet)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path === "/api/sentence-study/profile") return profile as never;
      return statisticsReceiptPage(String(path)) as never;
    });
  jest
    .mocked(apiPost)
    .mockReset()
    .mockImplementation(() => new Promise(() => undefined));
  mockFocusEffects.length = 0;
  mockFocusActive = undefined;
  mockUsePerformanceStats.mockReset().mockReturnValue({
    stats: undefined,
    profile: null,
    isLoading: true,
    refetch: mockRefetch,
  });
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});
afterEach(async () => {
  await act(async () => {}); // Flush the native reduced-motion preference read.
  await cleanupAsync();
  clients.splice(0).forEach((client) => client.clear());
  fixture.dispose();
  mockStatsCache.dispose();
  clock.mockRestore();
});

describe("StatsScreen", () => {
  it("publishes one cold paged report without rereading staged pages or resubscribing focus on every update", async () => {
    realSummary();
    mockFocusActive = true;
    fixture.runtime.setAvailable(true);
    await fixture.runtime.synchronize(
      snapshotLocalResource(
        "statistics",
        performanceProfileResource(authFetch),
      ),
      true,
    );
    const snapshot = {
      ...statisticsSnapshot(),
      daily: Array.from({ length: 245 }, (_, index) => {
        const date = new Date(`${statisticsDate()}T12:00:00Z`);
        date.setUTCDate(date.getUTCDate() - (244 - index));
        return { date: date.toISOString().slice(0, 10), reading: 60 };
      }),
      feed_rows: 474,
      receipt_rows: 0,
    };
    let releasePost!: () => void,
      releaseLastPage!: () => void,
      lastRequested!: () => void;
    const post = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    const lastPage = new Promise<void>((resolve) => {
      releaseLastPage = resolve;
    });
    const requested = new Promise<void>((resolve) => {
      lastRequested = resolve;
    });
    jest.mocked(apiPost).mockImplementation(async () => {
      await post;
      return snapshot as never;
    });
    jest.mocked(apiGet).mockImplementation(async (path) => {
      if (path === "/api/sentence-study/profile") return profile as never;
      const url = new URL(String(path), "https://api.test");
      const offset = Number(url.searchParams.get("offset"));
      const snapshotId = url.pathname.split("/")[4];
      expect(url.searchParams.get("limit")).toBe("200");
      if (url.pathname.endsWith("/feeds")) {
        if (offset === 400) {
          lastRequested();
          await lastPage;
        }
        const count = Math.min(200, snapshot.feed_rows - offset);
        return {
          snapshot_id: snapshotId,
          // Historical rows repeat feeds across dates; they are not 474
          // different channels rendered in a single ranking.
          rows: Array.from({ length: count }, (_, index) => {
            const ordinal = offset + index;
            const feedId = (ordinal % 2) + 1;
            return {
              date: snapshot.daily.at(-(Math.floor(ordinal / 2) + 1))!.date,
              feed_id: feedId,
              title: `Fixture feed ${feedId}`,
              image_url: null,
              normal_seconds: 1,
              intensive_seconds: 0,
            };
          }),
          next_offset:
            offset + count < snapshot.feed_rows ? offset + count : null,
        } as never;
      }
      expect(url.pathname.endsWith("/receipts")).toBe(true);
      if (offset === 2400) {
        lastRequested();
        await lastPage;
      }
      const count = Math.min(200, snapshot.receipt_rows - offset);
      return {
        snapshot_id: snapshotId,
        event_ids: Array.from(
          { length: count },
          (_, index) => `fixture:${offset + index}`,
        ),
        next_offset:
          offset + count < snapshot.receipt_rows ? offset + count : null,
      } as never;
    });
    const checkpoints = jest.spyOn(fixture.storage, "checkpoint");
    const activeReads = () =>
      checkpoints.mock.calls.filter(
        ([, id]) => id === `statistics:active:${statisticsZone()}`,
      ).length;
    render(<StatsScreen />);
    try {
      await screen.findByText("80%");
      expect(screen.getAllByTestId("stats-kpi-card")).toHaveLength(4);
      expect(screen.getAllByText("—")).toHaveLength(3);
      await waitFor(() => expect(clients[0].isFetching()).toBe(0));
      const initialReads = activeReads();
      expect(initialReads).toBeGreaterThan(0);
      await act(async () => {
        releasePost();
        await requested;
      });
      expect(activeReads()).toBeGreaterThanOrEqual(initialReads);
      expect(screen.getByTestId("stats-kpi-strip")).toBeVisible();
      expect(screen.queryByText(/loading/i)).toBeNull();
      expect(screen.queryByText("Not available right now.")).toBeNull();
      expect(mockFocusActivations).toHaveBeenCalledTimes(1);
      expect(apiPost).toHaveBeenCalledTimes(1);
      await act(async () => releaseLastPage());
      await screen.findByText("1h 30m");
      expect(
        await screen.findByTestId("stats-learning-trends-content"),
      ).toBeTruthy();
      expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
      expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
      expect(mockFocusActivations).toHaveBeenCalledTimes(1);
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(mockShowRefreshNotice).not.toHaveBeenCalled();
      expect(
        jest
          .mocked(apiGet)
          .mock.calls.filter(([path]) => String(path).includes("/snapshots/"))
          .length,
      ).toBe(3);
      await act(async () => {
        await fixture.runtime.synchronize(resource());
      });
      expect(apiPost).toHaveBeenCalledTimes(1);
    } finally {
      releasePost();
      releaseLastPage();
    }
  });
  it("reuses a fresh report on return focus and acquires once after five minutes", async () => {
    realSummary();
    await seed();
    fixture.runtime.setAvailable(true);
    await fixture.runtime.synchronize(
      snapshotLocalResource(
        "statistics",
        performanceProfileResource(authFetch),
      ),
      true,
    );
    fixture.runtime.setAvailable(false);
    mockFocusActive = true;
    const view = render(<StatsScreen />);
    await screen.findByText("1h 30m");
    await screen.findByTestId("stats-learning-trends-content");
    await waitFor(() => expect(clients[0].isFetching()).toBe(0));
    expect(mockFocusActivations).toHaveBeenCalledTimes(1);
    jest
      .mocked(apiPost)
      .mockClear()
      .mockImplementation(async () => statisticsSnapshot() as never);
    fixture.runtime.setAvailable(true);
    mockFocusActive = false;
    view.rerender(<StatsScreen />);
    mockFocusActive = true;
    view.rerender(<StatsScreen />);
    await act(async () => {
      await fixture.runtime.synchronize(resource());
    });
    expect(apiPost).not.toHaveBeenCalled();
    clock.mockReturnValue(Date.UTC(2026, 9, 5, 12, 5, 1));
    mockFocusActive = false;
    view.rerender(<StatsScreen />);
    mockFocusActive = true;
    view.rerender(<StatsScreen />);
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    await act(async () => {
      await fixture.runtime.synchronize(resource());
    });
    await waitFor(() =>
      expect(
        fixture.runtime.refreshState(`statistics:active:${statisticsZone()}`),
      ).toBe("idle"),
    );
    await waitFor(() => expect(clients[0].isFetching()).toBe(0));
    expect(mockFocusActivations).toHaveBeenCalledTimes(3);
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(screen.getByText("1h 30m")).toBeTruthy();
    expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
  });
  it("restores the actual shared stats model and RN screen before held requests after reopening SQL and Query runtime", async () => {
    realSummary();
    await seed();
    fixture.runtime.setAvailable(true);
    await fixture.runtime.synchronize(
      snapshotLocalResource(
        "statistics",
        performanceProfileResource(authFetch),
      ),
      true,
    );
    fixture.runtime.setAvailable(false);
    const view = render(<StatsScreen />);
    await screen.findByText("1h 30m");
    await screen.findByText(currentLabel());
    await screen.findByText("80%");
    await view.unmountAsync();
    clients.splice(0).forEach((client) => client.clear());
    mockStatsCache.dispose();
    mockStatsCache = new ClientReadCache(createMemoryCacheStorage());
    mockStatsCache.setScope(createCacheScope("https://api.test", "account-a"));
    await fixture.reopen(mockStatsCache);
    clock.mockReturnValue(Date.UTC(2026, 9, 5, 12, 5, 1));
    let finishSnapshot!: (value: unknown) => void;
    let finishProfile!: (value: unknown) => void;
    jest
      .mocked(apiPost)
      .mockClear()
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            finishSnapshot = resolve;
          }) as never,
      );
    jest
      .mocked(apiGet)
      .mockClear()
      .mockImplementation((path) => {
        if (path === "/api/sentence-study/profile")
          return new Promise((resolve) => {
            finishProfile = resolve;
          }) as never;
        return Promise.resolve(statisticsReceiptPage(String(path))) as never;
      });
    fixture.runtime.setAvailable(true);
    render(<StatsScreen />);
    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(apiGet).toHaveBeenCalledTimes(1);
    });
    await screen.findByText("1h 30m");
    expect(screen.getByText(currentLabel())).toBeTruthy();
    expect(screen.getByText("80%")).toBeTruthy();
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    const updatedSnapshot = statisticsSnapshot({ minutes: 120 });
    await act(async () => {
      finishSnapshot(updatedSnapshot);
      finishProfile(profile);
    });
    // The actual foreground owner now drains the original acquisition through
    // publication. A second fixture preparation would start a new held POST.
    await waitFor(async () => {
      const context = await fixture.runtime.context();
      expect(
        await context.checkpoint(`statistics:active:${statisticsZone()}`),
      ).toMatchObject({
        snapshot: updatedSnapshot.snapshot_id,
        coverage: "complete",
      });
    });
    const context = await fixture.runtime.context();
    const active = await context.checkpoint(
      `statistics:active:${statisticsZone()}`,
    );
    const included = await context.query({
      collection: "statistics-inclusions",
      parent: active!.snapshot!,
      limit: 200,
    });
    expect(
      included.records.map((row) => (row.value as { eventId: string }).eventId),
    ).toEqual([]);
    await screen.findByText("2h");
    expect(screen.getByText("80%")).toBeTruthy();
    jest
      .mocked(apiPost)
      .mockRejectedValue(new Error("private backend diagnostic"));
    jest
      .mocked(apiGet)
      .mockRejectedValue(new Error("private backend diagnostic"));
    const snapshotRequests = jest.mocked(apiPost).mock.calls.length;
    clock.mockReturnValue(Date.UTC(2026, 9, 5, 12, 10, 2));
    await returnToStats();
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledTimes(snapshotRequests + 1),
    );
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
    expect(screen.getByText("2h")).toBeTruthy();
    expect(screen.getByText(currentLabel())).toBeTruthy();
    expect(screen.queryByText("private backend diagnostic")).toBeNull();
  });
  it("keeps the published report on focus expiry and replaces the pending snapshot on explicit retry", async () => {
    realSummary();
    await seed();
    fixture.runtime.setAvailable(true);
    await fixture.runtime.synchronize(
      snapshotLocalResource(
        "statistics",
        performanceProfileResource(authFetch),
      ),
      true,
    );
    fixture.runtime.setAvailable(false);
    const context = await fixture.runtime.context();
    const expired = { ...statisticsSnapshot(), feed_rows: 1 };
    jest.mocked(apiPost).mockResolvedValue(expired as never);
    await synchronizeStatistics(context, statisticsZone());
    await synchronizeStatistics(context, statisticsZone());
    render(<StatsScreen />);
    await screen.findByText("1h 30m");
    await screen.findByText("80%");
    const fresh = statisticsSnapshot({ minutes: 120 });
    let release!: () => void, requested!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      requested = resolve;
    });
    jest
      .mocked(apiPost)
      .mockClear()
      .mockImplementation(async () => {
        requested();
        await held;
        return fresh as never;
      });
    jest.mocked(apiGet).mockImplementation(async (path) => {
      if (path === "/api/sentence-study/profile") return profile as never;
      if (String(path).includes(`/${expired.snapshot_id}/feeds`)) {
        const { ApiError } = jest.requireActual("@lumoralingo/api");
        throw new ApiError(410, "fixture snapshot expired");
      }
      return statisticsReceiptPage(String(path)) as never;
    });
    fixture.runtime.setAvailable(true);
    await returnToStats();
    await waitFor(async () => {
      expect(
        await context.checkpoint(`statistics:pending:${statisticsZone()}`),
      ).toMatchObject({ snapshot: null });
    });
    expect(apiPost).not.toHaveBeenCalled();
    const retry = fixture.runtime.synchronize(resource(), true);
    try {
      await act(async () => {
        await entered;
      });
      expect(screen.getByText("1h 30m")).toBeTruthy();
      expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
      expect(mockShowRefreshNotice).not.toHaveBeenCalled();
      await act(async () => {
        release();
        await retry;
      });
      await screen.findByText("2h");
      await waitFor(() =>
        expect(
          fixture.runtime.refreshState(`statistics:active:${statisticsZone()}`),
        ).toBe("idle"),
      );
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(mockShowRefreshNotice).not.toHaveBeenCalled();
      expect(
        await context.checkpoint(`statistics:active:${statisticsZone()}`),
      ).toMatchObject({ snapshot: fresh.snapshot_id });
    } finally {
      release();
    }
  });

  it("keeps a cold snapshot failure out of the layout when profile data is available", async () => {
    realSummary();
    fixture.runtime.setAvailable(true);
    jest
      .mocked(apiPost)
      .mockRejectedValue(new Error("private snapshot failure"));
    render(<StatsScreen />);
    expect(await screen.findByText("80%")).toBeTruthy();
    await screen.findAllByText("Not available right now.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Learning insights unavailable")).toBeNull();
    expect(screen.queryByText(/Your summary is still available/)).toBeNull();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.getByLabelText("Export Learning Trends")).toBeDisabled();
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
    const snapshotRequests = jest.mocked(apiPost).mock.calls.length;
    clock.mockReturnValue(Date.UTC(2026, 9, 5, 12, 0, 10));
    await returnToStats();
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledTimes(snapshotRequests + 1),
    );
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
    expect(screen.getByText("80%")).toBeTruthy();
    expect(screen.queryByText("private snapshot failure")).toBeNull();
  });

  it("shows one recovery state rather than empty report cards when all cold reads fail", async () => {
    realSummary();
    fixture.runtime.setAvailable(true);
    jest.mocked(apiPost).mockRejectedValue(new Error("private unavailable"));
    jest.mocked(apiGet).mockRejectedValue(new Error("private unavailable"));
    render(<StatsScreen />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByTestId("stats-kpi-strip")).toBeNull();
    expect(screen.queryByText("Learning Trends")).toBeNull();
    expect(screen.queryByText(/Your summary is still available/)).toBeNull();
    expect(screen.queryByText("private unavailable")).toBeNull();
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
    let release!: (value: unknown) => void;
    jest
      .mocked(apiPost)
      .mockClear()
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }) as never,
      );
    jest
      .mocked(apiGet)
      .mockImplementation(async (path) =>
        path === "/api/sentence-study/profile"
          ? (profile as never)
          : (statisticsReceiptPage(String(path)) as never),
      );
    fireEvent.press(retry);
    fireEvent.press(retry);
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    await act(async () => release(statisticsSnapshot()));
    await screen.findByText("1h 30m");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("shows the real card shells without loading indicators from the first render", () => {
    render(<StatsScreen />);
    expect(screen.getByTestId("stats-screen")).toHaveStyle({
      paddingTop: 40,
      paddingRight: 6,
      paddingBottom: 0,
      paddingLeft: 4,
    });
    expect(screen.getAllByTestId("stats-kpi-card")).toHaveLength(4);
    expect(screen.getAllByText("—")).toHaveLength(4);
    for (const title of ["Total Time", "Words Read", "Articles", "Clear Rate"])
      expect(screen.getByText(title)).toBeVisible();
    for (const title of [
      "Learning Trends",
      "Learning Activity",
      "Podcast Listening Ranking",
    ])
      expect(screen.getByText(title)).toBeVisible();
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });
  it("keeps the first-entry controls and scroll host mounted while the report loads", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    const view = render(<StatsScreen />);
    const day = screen.getByTestId("stats-granularity-day");
    expect(screen.queryByLabelText("Refresh learning insights")).toBeNull();
    const scroll = screen.getByTestId("stats-report-day");
    const cards = screen.getAllByTestId("stats-kpi-card");
    expect(screen.getByTestId("stats-kpi-strip")).toBeVisible();
    expect(screen.queryByText("42m")).toBeNull();

    mockUsePerformanceStats.mockReturnValue(loadedStats);
    view.rerender(<StatsScreen />);
    expect(screen.getByTestId("stats-granularity-day")).toBe(day);
    expect(screen.getByTestId("stats-report-day")).toBe(scroll);
    expect(
      screen
        .getAllByTestId("stats-kpi-card")
        .every((card, index) => card === cards[index]),
    ).toBe(true);
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    expect(screen.getByText("42m")).toBeTruthy();
    expect(screen.queryByLabelText("Refresh learning insights")).toBeNull();
    fireEvent.press(screen.getByRole("tab", { name: "Week" }));
    expect(screen.queryByTestId("stats-report-day")).toBeNull();
    fireEvent.press(screen.getByRole("tab", { name: "Day" }));
    expect(screen.getByTestId("stats-report-day")).toBe(scroll);
  });

  it("keeps cards visible with unknown values instead of the previous account's totals while switching scopes", async () => {
    realSummary();
    const firstScope = mockStatsCache.getScope();
    const nextScope = createCacheScope("https://api.test", "account-b");
    // Model two saved accounts. Seeding only after releasing the target read
    // introduces a genuine missing-report error instead of a pending read.
    mockStatsCache.setScope(nextScope);
    await seed({ minutes: 120 });
    mockStatsCache.setScope(firstScope);
    await seed();
    render(<StatsScreen />);
    await screen.findByText("1h 30m");
    const cards = screen.getAllByTestId("stats-kpi-card");
    const held = holdLocalRead();
    try {
      act(() => {
        mockStatsCache.setScope(nextScope);
      });
      await waitFor(() => expect(held.spy).toHaveBeenCalled());
      expect(
        screen
          .getAllByTestId("stats-kpi-card")
          .every((card, index) => card === cards[index]),
      ).toBe(true);
      expect(screen.getByTestId("stats-kpi-strip")).toBeVisible();
      expect(screen.getAllByText("—")).toHaveLength(4);
      expect(screen.queryByText("1h 30m")).toBeNull();
      expect(screen.queryByText(/loading/i)).toBeNull();
      expect(screen.queryByRole("progressbar")).toBeNull();
      await act(async () => held.release());
      await screen.findByText("2h");
      expect(screen.queryByText("1h 30m")).toBeNull();
      expect(
        screen
          .getAllByTestId("stats-kpi-card")
          .every((card, index) => card === cards[index]),
      ).toBe(true);
    } finally {
      held.release();
    }
  });

  it("uses flat underline tabs for day week month and updates the selected range", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    const day = screen.getByRole("tab", { name: "Day" });
    const week = screen.getByRole("tab", { name: "Week" });
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(screen.getByRole("tab", { name: "Month" })).not.toBeSelected();
    expect(day).toBeSelected();
    expect(week).not.toBeSelected();
    expect(day).toHaveStyle({
      minHeight: 44,
      paddingHorizontal: 12,
    });
    expect(StyleSheet.flatten(day.props.style)).not.toHaveProperty(
      "backgroundColor",
    );
    expect(screen.getByTestId("stats-tab-day-label")).toHaveStyle({
      fontSize: 12,
      fontWeight: "700",
    });
    fireEvent.press(week);
    expect(week).toBeSelected();
    expect(day).not.toBeSelected();
    let x = 0;
    for (const tab of [day, week, screen.getByRole("tab", { name: "Month" })]) {
      fireEvent(tab, "layout", { nativeEvent: { layout: { x, width: 80 } } });
      x += 80;
    }
    expect(screen.getByTestId("stats-tab-indicator")).toHaveStyle({
      height: 2,
    });
    for (const label of ["7D", "30D", "90D"])
      expect(screen.queryByText(label)).toBeNull();
  });
  it.each([false, true])(
    "swipes between adjacent periods without wrapping and follows tab presses (RTL=%s)",
    (rtl) => {
      const original = I18nManager.isRTL;
      I18nManager.isRTL = rtl;
      try {
        mockUsePerformanceStats.mockReturnValue(loadedStats);
        render(<StatsScreen />);
        const next = rtl ? 160 : -160;
        const selected = (name: string) =>
          expect(screen.getByRole("tab", { name })).toBeSelected();
        swipePeriod(-next);
        selected("Day");
        swipePeriod(next);
        selected("Week");
        expect(mockUsePerformanceStats).toHaveBeenCalledWith(
          84,
          "week",
          expect.any(Object),
        );
        swipePeriod(next);
        selected("Month");
        swipePeriod(next);
        selected("Month");
        swipePeriod(-next);
        selected("Week");
        fireEvent.press(screen.getByRole("tab", { name: "Month" }));
        swipePeriod(-next);
        selected("Week");
        swipePeriod(-next);
        selected("Day");
      } finally {
        I18nManager.isRTL = original;
      }
    },
  );
  it("keeps vertical scroll depth across Day to Week to Month swipes and tab presses", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    fireEvent.scroll(screen.getByTestId("stats-report-day"), {
      nativeEvent: { contentOffset: { x: 0, y: 480 } },
    });
    for (const period of ["week", "month"]) {
      expect(mockNativeScrollTo).toHaveBeenCalledWith(
        `stats-report-${period}`,
        {
          x: 0,
          y: 480,
          animated: false,
        },
      );
    }
    swipePeriod(-160);
    expect(screen.getByRole("tab", { name: "Week" })).toBeSelected();
    mockNativeScrollTo.mockClear();
    fireEvent.scroll(screen.getByTestId("stats-report-week"), {
      nativeEvent: { contentOffset: { x: 0, y: 760 } },
    });
    for (const period of ["day", "month"]) {
      expect(mockNativeScrollTo).toHaveBeenCalledWith(
        `stats-report-${period}`,
        {
          x: 0,
          y: 760,
          animated: false,
        },
      );
    }
    swipePeriod(-160);
    expect(screen.getByRole("tab", { name: "Month" })).toBeSelected();
    fireEvent.press(screen.getByRole("tab", { name: "Day" }));
    expect(screen.getByRole("tab", { name: "Day" })).toBeSelected();
    expect(
      mockNativeScrollTo.mock.calls
        .filter(([id]) => id === "stats-report-day")
        .at(-1)?.[1].y,
    ).toBe(760);
  });
  it("keeps Learning Activity at the same viewport position when period sections have different heights", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    const activityTops = { day: 700, week: 820, month: 780 };
    for (const [period, y] of Object.entries(activityTops)) {
      fireEvent.press(screen.getByTestId(`stats-granularity-${period}`));
      fireEvent(
        screen.getByTestId("stats-learning-activity-gesture-region"),
        "layout",
        {
          nativeEvent: { layout: { x: 0, y, width: 358, height: 260 } },
        },
      );
    }
    fireEvent.press(screen.getByRole("tab", { name: "Day" }));
    mockNativeScrollTo.mockClear();
    fireEvent.scroll(screen.getByTestId("stats-report-day"), {
      nativeEvent: { contentOffset: { x: 0, y: 740 } },
    });
    expect(mockNativeScrollTo).toHaveBeenCalledWith("stats-report-week", {
      x: 0,
      y: 860,
      animated: false,
    });
    expect(mockNativeScrollTo).toHaveBeenCalledWith("stats-report-month", {
      x: 0,
      y: 820,
      animated: false,
    });
  });
  it("tracks the shared pager position and selects the next period only after its spring settles", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);

    let finish!: (finished: boolean) => void;
    let releasePosition = 0;
    mockWithSpring.mockImplementationOnce((target, _config, complete) => {
      releasePosition = mockPagerPosition!.value;
      finish = complete!;
      return target;
    });
    swipePeriod(-195, 0, -720);
    expect(releasePosition).toBeCloseTo(0.5);
    expect(screen.getByRole("tab", { name: "Day" })).toBeSelected();
    expect(screen.queryByTestId("stats-report-week")).toBeNull();
    act(() => finish(true));
    expect(screen.getByRole("tab", { name: "Week" })).toBeSelected();
    expect(screen.getByTestId("stats-report-week")).toBeTruthy();
  });
  it("allows period swipes during cold loading outside the chart shells", () => {
    render(<StatsScreen />);
    expect(touchDown(195, 160)).not.toHaveBeenCalled();
    swipePeriod(-160);
    expect(screen.getByRole("tab", { name: "Week" })).toBeSelected();
  });
  it("ignores short and cancelled swipes but accepts a short horizontal fling", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    swipePeriod(-30);
    swipePeriod(-100, 0, 0, State.CANCELLED);
    expect(screen.getByRole("tab", { name: "Day" })).toBeSelected();
    swipePeriod(-24, 5, -600);
    expect(screen.getByRole("tab", { name: "Week" })).toBeSelected();
  });
  it("fails page swipes at touch-down throughout both chart cards using their current screen bounds", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    const bounds = new Map([
      ["stats-learning-trends-gesture-region", { pageY: 220, height: 360 }],
      ["stats-learning-activity-gesture-region", { pageY: 604, height: 240 }],
    ]);
    let scrollOffset = 0;
    mockMeasureRegion.mockImplementation((id: string) => {
      const region = bounds.get(id);
      return region
        ? {
            ...region,
            pageX: 16,
            width: 358,
            pageY: region.pageY - scrollOffset,
          }
        : null;
    });
    // Include headings, padding, and both horizontal edges, not only plots.
    for (const y of [220, 400, 580, 604, 720, 844]) {
      expect(touchDown(16, y)).toHaveBeenCalledTimes(1);
      expect(touchDown(374, y)).toHaveBeenCalledTimes(1);
    }
    expect(touchDown(195, 160)).not.toHaveBeenCalled();
    expect(touchDown(195, 592)).not.toHaveBeenCalled();
    // Measuring again must follow the cards after vertical scrolling.
    scrollOffset = 400;
    expect(touchDown(195, 250)).toHaveBeenCalledTimes(1);
    expect(touchDown(195, 720)).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "Day" })).toBeSelected();
    fireEvent.press(
      await screen.findByLabelText(`View study details for ${currentLabel()}`),
    );
    expect(screen.getByText(currentLabel())).toBeTruthy();
  });
  it("preserves annual selection while masking totals for a new range", async () => {
    await seed();
    mockUsePerformanceStats.mockImplementation((_days, granularity) =>
      granularity === "week"
        ? { ...loadedStats, stats: undefined, isLoading: true }
        : loadedStats,
    );
    const view = render(<StatsScreen />);
    await screen.findByText(currentLabel());
    const [day] = await screen.findAllByRole("button", {
      name: /minutes studied/,
    });
    const label = day.props.accessibilityLabel;
    fireEvent.press(day);
    expect(screen.getByLabelText(label)).toBeSelected();
    fireEvent.press(screen.getByText("Week"));
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    expect(screen.getByTestId("stats-kpi-strip")).toBeVisible();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.getByText("80%")).toBeVisible();
    expect(screen.queryByText(/loading/i)).toBeNull();
    expect(screen.queryByText("42m")).toBeNull();
    expect(screen.getByLabelText(label)).toBeSelected();
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      stats: { ...loadedStats.stats, study_time: { total_minutes: 60 } },
    });
    view.rerender(<StatsScreen />);
    expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
    expect(screen.getByText("1h")).toBeTruthy();
    expect(screen.getByLabelText(label)).toBeSelected();
  });
  it("keeps newly loaded Month widgets visible without redrawing unchanged cards during refresh", async () => {
    const sections = jest.spyOn(PerformanceWidgets, "SectionCard");
    try {
      realSummary();
      await seed({ minutes: 120 });
      fixture.runtime.setAvailable(true);
      render(<StatsScreen />);
      await screen.findByText(currentLabel());
      fireEvent.press(screen.getByText("Month"));
      await screen.findByText("Oct 2026");
      await screen.findByText("2h");
      await waitFor(() => expect(clients[0].isFetching()).toBe(0));
      const renders = sections.mock.calls.length;
      let release!: (value: unknown) => void;
      jest
        .mocked(apiPost)
        .mockClear()
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              release = resolve;
            }) as never,
        );
      let refresh!: Promise<void>;
      act(() => {
        refresh = fixture.runtime.synchronize(resource("month"), true);
      });
      await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
      expect(screen.getByText("Oct 2026")).toBeTruthy();
      expect(screen.getByText("2h")).toBeTruthy();
      expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
      expect(screen.queryByTestId("stats-learning-trends-pending")).toBeNull();
      expect(sections).toHaveBeenCalledTimes(renders);
      await act(async () => {
        release(statisticsSnapshot({ minutes: 120 }));
        await refresh;
      });
    } finally {
      sections.mockRestore();
    }
  });
  it("keeps the shell usable after a totals failure and revalidates on return focus", async () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const view = render(<StatsScreen />);
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      stats: undefined,
      error: "private backend error",
    });
    view.rerender(<StatsScreen />);
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
    expect(screen.queryByText("private backend error")).toBeNull();
    expect(screen.queryByText("Learning insights unavailable")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(screen.getByText("80%")).toBeTruthy();
    await returnToStats();
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });
  it("selects the latest trend bar after switching from Week back to committed Day data", async () => {
    await seed({
      daily: [
        { date: "2026-10-01", reading: 60 },
        { date: "2026-10-05", reading: 120 },
      ],
    });
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    fireEvent.press(screen.getByText("Week"));
    await screen.findByLabelText("View study details for Oct 5 – Oct 11, 2026");
    fireEvent.press(
      screen.getByLabelText("View study details for Sep 28 – Oct 4, 2026"),
    );
    expect(screen.getByText("Sep 28 – Oct 4, 2026")).toBeTruthy();
    fireEvent.press(screen.getByText("Day"));
    await screen.findByText(currentLabel());
    expect(screen.queryByText(periodLabel("2026-10-01"))).toBeNull();
  });
  it("keeps Learning Trends space reserved while local study details load", () => {
    const held = holdLocalRead();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const view = render(<StatsScreen />);
    expect(screen.getByText("Learning Trends")).toBeTruthy();
    expect(screen.queryByText("Export")).toBeNull();
    expect(screen.queryByText("Exporting")).toBeNull();
    const style =
      StyleSheet.flatten(
        within(view.getByTestId("stats-report-day")).getByTestId(
          "stats-learning-trends-pending",
          { includeHiddenElements: true },
        ).props.style,
      ) ?? {};
    expect(
      Math.max(Number(style.height ?? 0), Number(style.minHeight ?? 0)),
    ).toBeGreaterThanOrEqual(180);
    expect(screen.queryByText(">> NO_DATA_AVAILABLE")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/loading/i)).toBeNull();
    held.release();
  });
  it("retains loaded trend hosts and their selections across period changes", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const view = render(<StatsScreen />);
    await screen.findByText(currentLabel());
    fireEvent(view.getByTestId("stats-learning-trends-content"), "layout", {
      nativeEvent: { layout: { height: 332, width: 326, x: 0, y: 0 } },
    });
    const dayChart = screen.getByTestId("stats-learning-trends-content");
    await waitFor(() => expect(clients[0].isFetching()).toBe(0));
    fireEvent.press(screen.getByText("Week"));
    const weekChart = await screen.findByTestId(
      "stats-learning-trends-content",
    );
    const weekLabel = "Oct 5 – Oct 11, 2026";
    fireEvent.press(
      screen.getByLabelText(`View study details for ${weekLabel}`),
    );
    fireEvent.press(screen.getByText("Day"));
    expect(screen.getByTestId("stats-learning-trends-content")).toBe(dayChart);
    fireEvent.press(screen.getByText("Week"));
    expect(screen.getByTestId("stats-learning-trends-content")).toBe(weekChart);
    expect(screen.getByText(weekLabel)).toBeTruthy();
  });
  it("selects the latest trend before committing loaded range data", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const commits: Array<{ hasWeekData: boolean; hasSelectedWeek: boolean }> =
      [];
    let view: ReturnType<typeof render> | undefined;
    const weekLabel = "Oct 5 – Oct 11, 2026";
    const held = holdLocalRead();
    view = render(
      <React.Profiler
        id="stats-range-switch"
        onRender={() => {
          if (view)
            commits.push({
              hasWeekData: Boolean(
                view.queryByLabelText(`View study details for ${weekLabel}`),
              ),
              hasSelectedWeek: view.queryAllByText(weekLabel).length > 0,
            });
        }}
      >
        <StatsScreen />
      </React.Profiler>,
    );
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(held.spy).toHaveBeenCalled());
    expect(
      within(screen.getByTestId("stats-report-week")).getByTestId(
        "stats-learning-trends-pending",
        { includeHiddenElements: true },
      ),
    ).toBeTruthy();
    commits.length = 0;
    await act(async () => held.release());
    await screen.findByLabelText(`View study details for ${weekLabel}`);
    expect(commits.some((commit) => commit.hasWeekData)).toBe(true);
    expect(commits).not.toContainEqual({
      hasWeekData: true,
      hasSelectedWeek: false,
    });
  });
  it("does not render the top analytics heading", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    expect(screen.queryByText("Analytics")).toBeNull();
    expect(screen.queryByText("Performance")).toBeNull();
  });
  it("keeps KPI cards readable in a wrapped two-column strip", () => {
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      stats: {
        ...loadedStats.stats,
        reading_stats: {
          total_words: 1200,
          articles_count: 3,
          breakdown: { visual_reading_pages: 9, visual_reading_seconds: 360 },
        },
      },
    });
    const view = render(<StatsScreen />);
    for (const title of ["Total Time", "Words Read", "Articles", "Clear Rate"])
      expect(screen.getByText(title)).toBeTruthy();
    expect(screen.queryByText("Visual Pages")).toBeNull();
    const strip = screen.getByTestId("stats-kpi-strip");
    expect(strip.props.className).toContain("flex-row");
    expect(strip.props.className).toContain("flex-wrap");
    const cards = screen.getAllByTestId("stats-kpi-card");
    expect(cards).toHaveLength(4);
    cards.forEach((card) => {
      expect(card.props.className).toContain("flex-row");
      expect(card.props.className).toContain("items-center");
      expect(StyleSheet.flatten(card.props.style).flexBasis).toBe("48%");
    });
  });
  it("does not apply shadows to the stats selector or cards", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const view = render(<StatsScreen />);
    const surfaces = [
      view.getByTestId("stats-tab-strip"),
      ...view.getAllByTestId("performance-section-card"),
      ...screen.getAllByTestId("stats-kpi-card"),
    ];
    expect(view.getAllByTestId("performance-section-card")).toHaveLength(3);
    surfaces.forEach((surface) => {
      for (const key of [
        "shadowColor",
        "shadowOffset",
        "shadowOpacity",
        "shadowRadius",
        "elevation",
      ])
        expect(StyleSheet.flatten(surface.props.style)).not.toHaveProperty(key);
    });
  });
  it("does not render the Problem Distribution panel", () => {
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      profile: {
        ...loadedStats.profile,
        unclear_count: 4,
        vocab_gap_count: 1,
        grammar_gap_count: 1,
        meaning_gap_count: 1,
        collocation_gap_count: 1,
      },
    });
    render(<StatsScreen />);
    expect(screen.queryByText("Problem Distribution")).toBeNull();
  });
  it("does not render the Insights panel", () => {
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      profile: {
        ...loadedStats.profile,
        insights: ["Review long sentences more often"],
      },
    });
    render(<StatsScreen />);
    expect(screen.queryByText("Insights")).toBeNull();
  });
  it("does not render the Memory Curve card", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    expect(screen.queryByText("Memory Curve")).toBeNull();
  });
  it("exports committed Learning Trends data as a Web-compatible CSV", async () => {
    await seed({
      daily: [
        {
          date: statisticsDate(),
          reading: 300,
          visual_reading: 120,
          youtube: 180,
          sentence_study: 180,
          voice: 60,
          sentence_review_ms: 20_000,
          article_review_ms: 40_000,
          podcast: 180,
          podcast_normal: 60,
          podcast_intensive: 120,
        },
      ],
    });
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    expect(apiPost).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByLabelText("Export Learning Trends"));
    await waitFor(() =>
      expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1),
    );
    const [file, csv, options] = mockWriteAsStringAsync.mock.calls[0];
    expect(file).toMatch(
      /^file:\/\/\/cache\/learning-trends-day-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    expect(csv).toBe(
      "Period,Total (min),Reading (min),Visual Reading (min),YouTube (min),Sentence (min),Voice (min),Review (min),Podcast Normal (min),Podcast Intensive (min)\n2026-10-05,18,5,2,3,3,1,1,1,2",
    );
    expect(options).toEqual({ encoding: "utf8" });
    expect(mockShareAsync).toHaveBeenCalledWith(file, {
      mimeType: "text/csv",
      dialogTitle: "Export Learning Trends",
    });
    expect(mockShowNativeNotice).toHaveBeenCalledWith({
      title: { id: "learning:performance.export.readyTitle" },
      message: { id: "learning:performance.export.readyMessage" },
      tone: "success",
    });
    expect(mockShowNativeNotice.mock.calls.flat()).not.toContain(file);
  });
  it("offers distinct Voice Practice and Voice Lab development shortcuts", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    fireEvent.press(screen.getByLabelText("Open Voice Practice"));
    expect(mockRouterPush).toHaveBeenCalledWith("/voice");
    fireEvent.press(screen.getByLabelText("Open Voice Lab"));
    expect(mockRouterPush).toHaveBeenCalledWith("/voice-lab");
  });
  it("hides development diagnostics outside development builds", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    for (const label of [
      "Algo",
      "Curve",
      "Events",
      "Voice Practice",
      "Voice Lab",
    ])
      expect(screen.queryByText(label)).toBeNull();
  });
  it("reuses preloaded ranges without more local reads or focus resubscriptions", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    const effect = mockFocusEffects.at(-1)!;
    effect();
    await waitFor(() => expect(clients[0].isFetching()).toBe(0));
    const query = jest.spyOn(fixture.storage, "query");
    fireEvent.press(screen.getByText("Week"));
    await screen.findByText("Oct 5 – Oct 11, 2026");
    expect(query).not.toHaveBeenCalled();
    expect(mockFocusEffects.at(-1)).toBe(effect);
    expect(mockRefetch).not.toHaveBeenCalled();
    fireEvent.press(screen.getByText("Month"));
    await screen.findByText("Oct 2026");
    expect(query).not.toHaveBeenCalled();
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(mockFocusEffects.at(-1)).toBe(effect);
  });
  it("keeps Month selected when background period reads complete", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const held = holdLocalRead();
    render(<StatsScreen />);
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(held.spy).toHaveBeenCalled());
    fireEvent.press(screen.getByText("Month"));
    await act(async () => held.release());
    await screen.findByText("Oct 2026");
    expect(screen.getByText("Oct 2026")).toBeTruthy();
    expect(screen.queryByText("Oct 5 – Oct 11, 2026")).toBeNull();
  });
  it("reuses pending snapshot preparation across repeated return-focus updates", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    fixture.runtime.setAvailable(true);
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    jest
      .mocked(apiPost)
      .mockClear()
      .mockImplementation(() => new Promise(() => undefined));
    const effect = mockFocusEffects.at(-1)!;
    effect();
    clock.mockReturnValue(Date.UTC(2026, 9, 5, 12, 5, 1));
    await act(async () => {
      effect();
      effect();
    });
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(mockRefetch).toHaveBeenCalledTimes(2);
  });
  it("keeps usable summary data quiet and restores missing details after automatic publication", async () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const query = jest
      .spyOn(fixture.storage, "checkpoint")
      .mockRejectedValue(new Error("private provider detail"));
    render(<StatsScreen />);
    await screen.findAllByText("Not available right now.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
    expect(screen.queryByText("private provider detail")).toBeNull();
    query.mockRestore();
    await act(async () => {
      await seed();
    });
    await screen.findByText(currentLabel());
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(apiPost).toHaveBeenCalledTimes(1);
  });
  it("settles a rejected background focus refresh without disturbing the retained report", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    mockRefetch.mockRejectedValueOnce(new Error("retired focus read"));
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    const effect = mockFocusEffects.at(-1)!;
    effect();
    await act(async () => {
      effect();
    });
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("42m")).toBeTruthy();
    expect(screen.getByText(currentLabel())).toBeTruthy();
    expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
    expect(mockShowRefreshNotice).not.toHaveBeenCalled();
  });
  it("refreshes stats and the single shared snapshot on return after five minutes", async () => {
    await seed();
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    fixture.runtime.setAvailable(true);
    render(<StatsScreen />);
    await screen.findByText(currentLabel());
    const effect = mockFocusEffects.at(-1)!;
    effect();
    expect(mockRefetch).not.toHaveBeenCalled();
    jest
      .mocked(apiPost)
      .mockClear()
      .mockImplementation(async () => statisticsSnapshot() as never);
    clock.mockReturnValue(Date.UTC(2026, 9, 5, 12, 5, 1));
    await act(async () => {
      effect();
    });
    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledTimes(1);
  });
});
