import React from "react";
import {
  act,
  cleanup,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComicOcrJobEvent, ContentOcrJobResponse } from "./comicApi";

const mocks = vi.hoisted(() => {
  const listeners = new Set<(event: ComicOcrJobEvent) => void>();
  return {
    listeners,
    library: vi.fn(),
    getJob: vi.fn(),
    startJob: vi.fn(),
    syncToken: vi.fn(),
  };
});
vi.mock("./comicApi", () => ({
  getComicOcrItemJob: mocks.getJob,
  startComicOcrItemJob: mocks.startJob,
  refreshVisualReadingIndex: vi.fn(),
  subscribeComicOcrItemJobs: (listener: (event: ComicOcrJobEvent) => void) => {
    mocks.listeners.add(listener);
    return () => {
      mocks.listeners.delete(listener);
    };
  },
}));
vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
  useComicLibraryReadModel: mocks.library,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({ getScope: () => "alice" }),
}));
vi.mock("./useComicImageAuthToken", () => ({
  useComicImageAuthToken: () => ({
    accessToken: null,
    syncAccessToken: mocks.syncToken,
  }),
}));
vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));
vi.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
vi.mock("./ComicLibraryParts", async () => {
  const React = await import("react");
  return {
    ComicLibraryCard: (props: object) =>
      React.createElement("ComicLibraryCard", props),
  };
});
vi.mock("expo-router", async () => {
  const React = await import("react");
  return {
    useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
    useFocusEffect: (effect: () => void) => React.useEffect(effect, [effect]),
  };
});

import ComicLibraryScreen from "./ComicLibraryScreen";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ComicLibraryScreen OCR ownership", () => {
  it("discovers each source once and receives background updates without rescanning the catalog", async () => {
    vi.useFakeTimers();
    const job: ContentOcrJobResponse = {
      job_id: 1,
      source_id: "comic:one:0",
      source_type: "comic",
      scope: "item",
      trigger: "manual_item_batch",
      status: "processing",
      total_targets: 4,
      processed_targets: 1,
      ready_targets: 1,
      no_text_targets: 0,
      failed_targets: 0,
      progress_percent: 25,
      created_at: "2026-09-05T00:00:00Z",
      updated_at: "2026-09-05T00:00:00Z",
    };
    mocks.library.mockReturnValue({
      data: {
        items: [
          { id: "one", source_id: "comic:one:0", title: "One", page_count: 4 },
          { id: "two", source_id: "comic:two:0", title: "Two", page_count: 4 },
        ],
        hasContent: true,
        hasState: true,
        isLoading: false,
        isRefreshing: false,
        failure: null,
      },
      actions: { refresh: vi.fn() },
    });
    mocks.getJob.mockImplementation(async (source: string) => ({
      job: source === job.source_id ? job : null,
    }));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ComicLibraryScreen />
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mocks.getJob).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mocks.getJob).toHaveBeenCalledTimes(2);
    act(() => {
      for (const listener of mocks.listeners)
        listener({
          kind: "job",
          sourceId: job.source_id,
          job: { ...job, status: "completed" },
        });
    });
    const cards = screen.UNSAFE_getAllByType("ComicLibraryCard" as never);
    expect(cards.find((card) => card.props.ocrJob)?.props.ocrJob.status).toBe(
      "completed",
    );
    view.unmount();
    client.clear();
    expect(mocks.listeners.size).toBe(0);
  });
});
