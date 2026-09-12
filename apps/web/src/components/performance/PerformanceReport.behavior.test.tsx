import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { createClientReadQueryClient } from "@lumoralingo/shared";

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
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
}));

vi.mock("../../api/auth", () => ({
  authFetch: async (path: string, options: RequestInit) =>
    Response.json(await apiMocks.apiGet(path, options)),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => apiMocks.cache,
  getWebClientReadQueryClient: () => apiMocks.queries.client,
}));

vi.mock("../layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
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

const performanceData = {
  study_time: { total_minutes: 90 },
  reading_stats: { total_words: 1250, articles_count: 3 },
};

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

const studyTimeData = {
  daily: [],
  podcast_channels: [],
};

describe("PerformanceReport loading", () => {
  beforeEach(() => {
    apiMocks.apiGet.mockReset();
    apiMocks.cache = new ClientReadCache(createMemoryCacheStorage());
    apiMocks.cache.setScope("account-a");
    apiMocks.queries = createClientReadQueryClient(apiMocks.cache);
  });

  afterEach(() => {
    apiMocks.queries.dispose();
    apiMocks.cache.dispose();
    vi.restoreAllMocks();
  });

  it("shows a responsive, accessible dashboard skeleton until initial metrics load", async () => {
    const performanceRequest = createDeferred<typeof performanceData>();
    const profileRequest = createDeferred<typeof profileData>();
    const studyTimeRequest = createDeferred<typeof studyTimeData>();

    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url === "/api/sentence-study/profile") {
        return profileRequest.promise;
      }
      if (url.includes("/api/performance/study-time?days=365")) {
        return Promise.resolve(studyTimeData);
      }
      if (url.startsWith("/api/performance/study-time?")) {
        return studyTimeRequest.promise;
      }
      return performanceRequest.promise;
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
    expect(screen.getAllByTestId("stats-kpi-skeleton")).toHaveLength(4);
    expect(screen.getByTestId("stats-kpi-skeleton-grid")).toHaveClass(
      "grid-cols-2",
      "sm:grid-cols-4",
    );
    expect(screen.getByText("Learning Trends")).toBeInTheDocument();
    expect(screen.getByText("Learning Activity")).toBeInTheDocument();
    expect(screen.getByText("Podcast Listening Ranking")).toBeInTheDocument();
    expect(container.querySelector(".animate-spin")).not.toBeInTheDocument();
    expect(screen.queryByText(/analyzing metrics/i)).not.toBeInTheDocument();

    performanceRequest.resolve(performanceData);
    profileRequest.resolve(profileData);
    studyTimeRequest.resolve(studyTimeData);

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
    const weekPerformanceRequest = createDeferred<typeof performanceData>();
    const weekProfileRequest = createDeferred<typeof profileData>();
    const weekStudyTimeRequest = createDeferred<typeof studyTimeData>();

    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url.includes("granularity=week")) {
        if (url.startsWith("/api/performance/study-time?")) {
          return weekStudyTimeRequest.promise;
        }
        return weekPerformanceRequest.promise;
      }
      if (url === "/api/sentence-study/profile") {
        const profileCalls = apiMocks.apiGet.mock.calls.filter(
          ([requestUrl]) => requestUrl === "/api/sentence-study/profile",
        ).length;
        return profileCalls > 1
          ? weekProfileRequest.promise
          : Promise.resolve(profileData);
      }
      if (url.includes("/api/performance/study-time?days=365")) {
        return Promise.resolve(studyTimeData);
      }
      if (url.startsWith("/api/performance/study-time?")) {
        return Promise.resolve(studyTimeData);
      }
      return Promise.resolve(performanceData);
    });

    render(
      <MemoryRouter>
        <PerformanceReport />
      </MemoryRouter>,
    );

    expect(await screen.findByText("1h 30m")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Week" }));

    expect(
      screen.queryByRole("status", { name: "Loading statistics dashboard" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Study contribution graph")).toBeVisible();
    expect(screen.queryByText("1h 30m")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(apiMocks.apiGet).toHaveBeenCalledWith(
        expect.stringContaining("granularity=week"),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    weekPerformanceRequest.resolve(performanceData);
    weekProfileRequest.resolve(profileData);
    weekStudyTimeRequest.resolve(studyTimeData);

    expect(await screen.findByText("1h 30m")).toBeVisible();
  });

  it("replaces the skeleton with the existing fetch error state", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    apiMocks.apiGet.mockImplementation((url: string) => {
      if (url.includes("/api/performance/study-time?days=365")) {
        return Promise.resolve(studyTimeData);
      }
      return Promise.reject(new Error("network unavailable"));
    });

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
  });
});
