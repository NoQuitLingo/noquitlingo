import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import {
  navigationContinueResource,
  navigationSummaryResource,
  performanceProfileResource,
  sentenceReviewPreviewResource,
  readingReviewPreviewResource,
  podcastReviewPreviewResource,
} from "@lumoralingo/shared/client-cache";
import {
  reviewWorkspaceResource,
  snapshotLocalResource,
} from "@lumoralingo/shared/local-data";
import NavDashboard from "../../views/NavDashboard";
import ReviewHub from "../../views/ReviewHub";
import { authFetch } from "../../api/auth";
import { act, cleanup } from "@testing-library/react";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../../test/localDataFixture";
import {
  statisticsSnapshot,
  statisticsReceiptPage,
  prepareStatistics,
} from "../../test/statisticsFixture";
let business: WebLocalFixture;

import PerformanceReportPage from "./PerformanceReport";
import { ToastProvider } from "../ui/Toast";
const PerformanceReport = () => (
  <ToastProvider>
    <PerformanceReportPage />
  </ToastProvider>
);

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
}));

async function readResponse(path: string, options: RequestInit) {
  const value = await apiMocks.apiGet(path, options);
  return path.startsWith("/api/review-workspace/")
    ? Response.json(value, {
        headers: { "Cache-Control": "private, max-age=0" },
      })
    : businessJson(value);
}
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  apiGet: (...args: unknown[]) => apiMocks.apiGet(...args),
  apiPost: (...args: unknown[]) => apiMocks.apiPost(...args),
  authFetch: readResponse,
}));
vi.mock("../../api/auth", async (original) => ({
  ...(await original<typeof import("../../api/auth")>()),
  authFetch: readResponse,
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => apiMocks.cache,
  getWebClientReadQueryClient: () => apiMocks.queries.client,
}));

vi.mock("../layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));
vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { betaFeaturesEnabled: false } },
  }),
}));
vi.mock("../../utils/desktopBridge", () => ({ isDesktopRuntime: () => false }));
vi.mock("../../views/audiobook/useStartAudiobookListening", () => ({
  useStartAudiobookListening: () => ({ start: vi.fn(), resolvingKey: null }),
}));
vi.mock("../../views/navDashboard/podcastRoutePreload", () => ({
  preloadPodcastRoute: () => Promise.resolve(),
}));

vi.mock("./widgets/StudyTimeChart", () => ({
  default: () => <div>Study time chart</div>,
}));

vi.mock("./widgets/StudyContributionGraph", () => ({
  default: () => <div>Study contribution graph</div>,
}));

vi.mock("./widgets/PodcastChannelRanking", () => ({
  default: () => <div>Podcast channel ranking</div>,
}));

const profileData = {
  unclear_count: 0,
  vocab_gap_count: 0,
  grammar_gap_count: 0,
  meaning_gap_count: 0,
  collocation_gap_count: 0,
  total_sentences_studied: 10,
  clear_count: 8,
  clear_rate: 0.8,
};

describe("PerformanceReport loading", () => {
  beforeEach(async () => {
    apiMocks.apiGet.mockReset();
    apiMocks.apiPost
      .mockReset()
      .mockImplementation(async () => statisticsSnapshot({ daily: [] }));
    apiMocks.cache = new ClientReadCache(createMemoryCacheStorage());
    apiMocks.cache.setScope(
      createCacheScope("https://statistics.test", "account-a"),
    );
    business = await createWebLocalFixture(apiMocks.cache);
    apiMocks.queries = createClientReadQueryClient(apiMocks.cache);
  });

  afterEach(() => {
    cleanup();
    business.dispose();
    apiMocks.queries.dispose();
    apiMocks.cache.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("restores saved Stats and Review on Home so first visits do not wait for durable reads", async () => {
    apiMocks.apiGet.mockImplementation(async (url: string) => {
      if (url.includes("/receipts")) return statisticsReceiptPage(url);
      if (url.includes("/api/content/continue")) return { items: [] };
      if (url.includes("/api/content/source-summary"))
        return {
          schema_version: "1.0",
          collections: Object.fromEntries(
            ["reading", "podcast", "audiobook", "visual-reading"].map((id) => [
              id,
              { count: 0, previews: [] },
            ]),
          ),
        };
      if (url.startsWith("/api/review-workspace/")) {
        const request = new URL(url, "https://statistics.test");
        const reading = request.searchParams.get("category") === "reading";
        const summary = {
          cover_url: null,
          entry_count: 1,
          eligible_task_count: 1,
        };
        const items = !reading
          ? []
          : request.pathname.endsWith("/sources")
            ? [
                {
                  ...summary,
                  id: "book:1",
                  title: "Saved review book",
                  index_initial: "S",
                  sort_key: "saved",
                  unit_count: 1,
                },
              ]
            : [
                {
                  ...summary,
                  id: "epub:book:0",
                  source_id: "book:1",
                  source_title: "Saved review book",
                  title: "Saved review chapter",
                  source_type: "epub",
                  unit_index: 0,
                  revision: "saved",
                  preview: "A saved chapter sentence.",
                },
              ];
        return {
          items,
          total_count: items.length,
          entry_count: items.length,
          eligible_task_count: items.length,
          next_cursor: null,
          complete: true,
          version: "saved-workspace",
          initials: reading ? { S: 1 } : {},
        };
      }
      if (url === "/api/sentence-study/profile") return profileData;
      if (url.startsWith("/api/review/queue")) return { count: 2, items: [] };
      if (url.startsWith("/api/reading-review/queue"))
        return {
          due_count: 1,
          total_count: 1,
          items: [
            {
              id: 12,
              unit_source_id: "epub:book:0",
              title: "Saved review chapter",
              metadata: {},
            },
          ],
        };
      if (url === "/api/podcast-review/inventory")
        return {
          due_count: 0,
          new_count: 0,
          pending_sync_count: 0,
          upload_failed_count: 0,
          first_due_clip: null,
          first_new_clip: null,
        };
      throw new Error(`Unexpected saved-tab warmup route: ${url}`);
    });
    await prepareStatistics(business);
    await business.runtime.synchronize(
      snapshotLocalResource(
        "statistics",
        performanceProfileResource(authFetch),
      ),
      true,
    );
    await business.runtime.synchronize(
      snapshotLocalResource(
        "navigation",
        navigationContinueResource(authFetch, { locale: "en-US" }),
      ),
      true,
    );
    await business.runtime.synchronize(
      snapshotLocalResource(
        "navigation",
        navigationSummaryResource(authFetch, {
          locale: "en-US",
          previewLimit: 12,
        }),
      ),
      true,
    );
    await business.runtime.synchronize(
      snapshotLocalResource(
        "learning",
        sentenceReviewPreviewResource(authFetch, "en-US"),
      ),
      true,
    );
    await business.runtime.synchronize(
      snapshotLocalResource(
        "learning",
        readingReviewPreviewResource(authFetch, "en-US"),
      ),
      true,
    );
    await business.runtime.synchronize(
      snapshotLocalResource(
        "learning",
        podcastReviewPreviewResource(authFetch, "en-US"),
      ),
      true,
    );
    for (const category of ["reading", "podcast"] as const) {
      for (const view of ["sources", "units"] as const) {
        const size = view === "sources" ? 8 : 6;
        await business.runtime.synchronize(
          reviewWorkspaceResource(authFetch, view, { category }, size),
          true,
        );
      }
    }
    business.runtime.setAvailable(false);
    apiMocks.apiGet.mockClear();
    apiMocks.apiPost.mockClear();
    let runIdle!: IdleRequestCallback;
    const scheduleIdle = vi.fn((callback: IdleRequestCallback) => {
      runIdle = callback;
      return 42;
    });
    vi.stubGlobal("requestIdleCallback", scheduleIdle);
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    const view = render(
      <MemoryRouter>
        <NavDashboard />
      </MemoryRouter>,
    );
    expect(scheduleIdle).not.toHaveBeenCalled();
    await waitFor(() => expect(scheduleIdle).toHaveBeenCalledOnce());
    act(() => runIdle({ didTimeout: false, timeRemaining: () => 10 }));
    await waitFor(() => {
      for (const feature of ["statistics", "learning"]) {
        const saved = apiMocks.queries.client.getQueryCache().findAll({
          queryKey: [
            "local-data",
            apiMocks.cache.getScope(),
            business.runtime.getAdmission()!.epoch,
            feature,
          ],
        });
        expect(saved).toHaveLength(feature === "statistics" ? 3 : 4);
        expect(saved.every((query) => query.state.status === "success")).toBe(
          true,
        );
      }
    });
    expect(apiMocks.apiGet).not.toHaveBeenCalled();
    expect(apiMocks.apiPost).not.toHaveBeenCalled();

    const held = createDeferred<void>();
    const query = business.storage.query.bind(business.storage);
    vi.spyOn(business.storage, "query").mockImplementation(
      async (scope, request) => {
        await held.promise;
        return query(scope, request);
      },
    );
    try {
      view.rerender(
        <MemoryRouter>
          <PerformanceReport />
        </MemoryRouter>,
      );
      expect(screen.getByText("1h 30m")).toBeVisible();
      expect(screen.getByText("1.3K")).toBeVisible();
      expect(screen.getByText("80%")).toBeVisible();
      expect(
        screen.queryByRole("status", { name: "Loading statistics dashboard" }),
      ).not.toBeInTheDocument();

      const liveInventory = createDeferred<unknown>();
      apiMocks.apiGet.mockImplementation(() => liveInventory.promise);
      view.rerender(
        <MemoryRouter key="review" initialEntries={["/review?tab=reading"]}>
          <QueryClientProvider client={apiMocks.queries.client}>
            <ToastProvider>
              <ReviewHub showTopNav={false} />
            </ToastProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
      expect(
        screen.getByRole("button", { name: "Review this selection" }),
      ).toBeVisible();
      expect(
        screen.getAllByText("Saved review chapter").length,
      ).toBeGreaterThan(0);
      view.unmount();
      liveInventory.resolve({
        pending_sync_count: 0,
        upload_failed_count: 0,
      });
    } finally {
      await act(async () => held.resolve());
    }
  });

  it("keeps labeled cards and chart shells visible until initial metrics load", async () => {
    const performanceRequest =
      createDeferred<ReturnType<typeof statisticsSnapshot>>();
    const profileRequest = createDeferred<typeof profileData>();
    const studyTimeRequest = createDeferred<void>();
    apiMocks.apiPost.mockImplementation(() => performanceRequest.promise);

    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url === "/api/sentence-study/profile") {
        return profileRequest.promise;
      }
      if (url.includes("/receipts"))
        return studyTimeRequest.promise.then(() => statisticsReceiptPage(url));
      throw new Error(`Unexpected statistics route: ${url}`);
    });

    const { container } = render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );

    const loadingStatus = screen.getByRole("status", {
      name: "Loading statistics dashboard",
    });
    expect(loadingStatus).toHaveAttribute("aria-busy", "true");
    expect(loadingStatus).toHaveClass("sr-only");
    expect(screen.getAllByTestId("stats-kpi-card")).toHaveLength(4);
    expect(screen.getAllByText("—")).toHaveLength(4);
    expect(screen.getByTestId("stats-kpi-grid")).toHaveClass(
      "grid-cols-2",
      "sm:grid-cols-4",
    );
    expect(screen.getByText("Learning Trends")).toBeInTheDocument();
    expect(screen.getByText("Learning Activity")).toBeInTheDocument();
    expect(screen.getByText("Podcast Listening Ranking")).toBeInTheDocument();
    expect(container.querySelector(".animate-spin")).not.toBeInTheDocument();
    expect(screen.queryByText(/analyzing metrics/i)).not.toBeInTheDocument();

    await act(async () => {
      performanceRequest.resolve(statisticsSnapshot({ daily: [] }));
      profileRequest.resolve(profileData);
      studyTimeRequest.resolve();
      await prepareStatistics(business);
    });

    await waitFor(() => {
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
    expect(screen.getByText("1h 30m")).toBeVisible();
    expect(screen.getByText("1.3K")).toBeVisible();
    expect(screen.getByText("80%")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Export Learning Trends" }),
    ).toBeVisible();
    for (const retiredPanel of [
      "Visual Reading",
      "Problem Distribution",
      "Memory Curve",
    ]) {
      expect(screen.queryByText(retiredPanel)).not.toBeInTheDocument();
    }
  });

  it("keeps the independent annual grid mounted while a new granularity is pending", async () => {
    const user = userEvent.setup();
    const weekStudyTimeRequest = createDeferred<void>();

    apiMocks.apiGet.mockImplementation(async (url: string) =>
      url.includes("/receipts") ? statisticsReceiptPage(url) : profileData,
    );
    await prepareStatistics(business);
    business.runtime.setAvailable(false);

    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );

    expect(await screen.findByText("1h 30m")).toBeVisible();
    const day = screen.getByRole("button", { name: "Day" });
    const week = screen.getByRole("button", { name: "Week" });
    expect(day).toHaveAttribute("aria-pressed", "true");
    expect(week).toHaveAttribute("aria-pressed", "false");
    expect(day).toHaveClass("border-b-2", "text-sm", "font-semibold");
    for (const retiredStyle of [
      "bg-action-primary-bg",
      "font-mono",
      "shadow-accent",
    ]) {
      expect(day).not.toHaveClass(retiredStyle);
    }

    const checkpoint = business.storage.checkpoint.bind(business.storage);
    const reads = vi
      .spyOn(business.storage, "checkpoint")
      .mockImplementation(async (scope, id) => {
        await weekStudyTimeRequest.promise;
        return checkpoint(scope, id);
      });
    await user.click(week);
    expect(week).toHaveAttribute("aria-pressed", "true");
    expect(week).toHaveClass("border-action-primary-bg");
    expect(day).toHaveAttribute("aria-pressed", "false");
    expect(day).toHaveClass("border-transparent");

    expect(
      screen.queryByRole("status", { name: "Loading statistics dashboard" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Study contribution graph")).toBeVisible();
    expect(screen.queryByText("1h 30m")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(reads).toHaveBeenCalledWith(
        apiMocks.cache.getScope(),
        expect.stringContaining("statistics:"),
      );
    });

    await act(async () => weekStudyTimeRequest.resolve());

    expect(await screen.findByText("1h 30m")).toBeVisible();
  });

  it("updates committed metrics from background publication without a manual refresh control", async () => {
    apiMocks.apiGet.mockImplementation(async (url: string) =>
      url.includes("/receipts") ? statisticsReceiptPage(url) : profileData,
    );
    await prepareStatistics(business);
    business.runtime.setAvailable(false);
    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );
    expect(await screen.findByText("1h 30m")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Refresh learning insights" }),
    ).not.toBeInTheDocument();
    apiMocks.apiPost.mockImplementation(async () =>
      statisticsSnapshot({ minutes: 120 }),
    );
    await act(async () => prepareStatistics(business));
    expect(await screen.findByText("2h")).toBeVisible();
    expect(screen.getByText("1.3K")).toBeVisible();
  });

  it("does not insert a warning or make summary claims when only the profile is available", async () => {
    apiMocks.apiGet.mockResolvedValue(profileData);
    apiMocks.apiPost.mockRejectedValue(new Error("private snapshot failure"));
    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );
    expect(await screen.findByText("80%")).toBeVisible();
    await screen.findAllByText("Not available right now.");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Your summary is still available/)).toBeNull();
    expect(screen.getAllByText("—")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "Export Learning Trends" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Refresh learning insights" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("80%")).toBeVisible();
    expect(screen.queryByText("private snapshot failure")).toBeNull();
  });

  it("does not insert a partial warning when committed metrics are available but the profile fails", async () => {
    apiMocks.apiGet.mockImplementation(async (url: string) => {
      if (url.includes("/receipts")) return statisticsReceiptPage(url);
      throw new Error("private profile failure");
    });
    await prepareStatistics(business);
    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );
    expect(await screen.findByText("1h 30m")).toBeVisible();
    await waitFor(() =>
      expect(apiMocks.apiGet).toHaveBeenCalledWith(
        "/api/sentence-study/profile",
        expect.anything(),
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText("private profile failure")).toBeNull();
    expect(screen.getByText("Study time chart")).toBeVisible();
  });

  it("waits for the pending profile instead of flashing whole-report recovery", async () => {
    const held = createDeferred<typeof profileData>();
    apiMocks.apiGet.mockImplementation(() => held.promise);
    apiMocks.apiPost.mockRejectedValue(new Error("private snapshot failure"));
    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );
    await waitFor(() => expect(apiMocks.apiPost).toHaveBeenCalled());
    expect(
      screen.getByRole("status", { name: "Loading statistics dashboard" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => held.resolve(profileData));
    expect(await screen.findByText("80%")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("replaces the skeleton with the existing fetch error state", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apiMocks.apiGet.mockRejectedValue(new Error("network unavailable"));
    apiMocks.apiPost.mockRejectedValue(new Error("network unavailable"));

    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("status", { name: "Loading statistics dashboard" }),
    ).toBeVisible();
    expect(
      await screen.findByText(
        "We couldn't load your learning insights. Check your connection and try again.",
      ),
    ).toBeVisible();
    expect(screen.queryByText("DATA_FETCH_ERROR")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Refresh learning insights" }),
    ).not.toBeInTheDocument();

    apiMocks.apiPost.mockImplementation(async () => statisticsSnapshot());
    apiMocks.apiGet.mockImplementation(async (url: string) =>
      url.includes("/receipts") ? statisticsReceiptPage(url) : profileData,
    );
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("1h 30m")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});
