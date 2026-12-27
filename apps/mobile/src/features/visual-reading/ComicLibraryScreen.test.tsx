import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComicOcrJobEvent, ContentOcrJobResponse } from "./comicApi";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";

const mocks = vi.hoisted(() => {
  const listeners = new Set<(event: ComicOcrJobEvent) => void>();
  return {
    listeners,
    cache: null as unknown as ClientReadCache,
    library: vi.fn(),
    collections: vi.fn(),
    getJob: vi.fn(),
    startJob: vi.fn(),
    syncToken: vi.fn(),
    chooseFiles: vi.fn(),
  };
});
vi.mock("../content-upload/MobileContentUploadProvider", () => ({
  useMobileContentUploadActions: () => ({ chooseFiles: mocks.chooseFiles }),
}));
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
vi.mock("@noquitlingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/shared")>()),
  useComicLibraryReadModel: mocks.library,
  useLibraryCollectionsReadModel: mocks.collections,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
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
vi.mock("../sources/screens/LibraryCollectionOrganizer", () => ({
  LibraryCollectionOrganizer: () => null,
}));
vi.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
// Scope these tests to the screen/read model; native list layout is device-owned.
vi.mock("@legendapp/list/react-native", async () => {
  const React = await import("react");
  const { FlatList } = await import("react-native");
  return {
    LegendList: (props: React.ComponentProps<typeof FlatList>) =>
      React.createElement(FlatList, props),
  };
});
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

beforeEach(() => {
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("alice");
  mocks.collections.mockReset();
  mocks.getJob.mockReset();
  mocks.library.mockReset();
  mocks.startJob.mockReset();
  mocks.syncToken.mockReset();
  mocks.chooseFiles.mockReset();
  mocks.listeners.clear();
});

afterEach(() => {
  cleanup();
  mocks.cache.dispose();
  vi.useRealTimers();
});

describe("ComicLibraryScreen OCR ownership", () => {
  it.each([false, true])(
    "keeps unknown catalog counts out of the loading header (directoryReady=%s)",
    (directoryReady) => {
      mocks.collections.mockReturnValue({
        data: {
          source: directoryReady
            ? {
                source_db_id: 1,
                source_id: "builtin:visual-reading:local",
                source_type: "visual-reading",
                title: "Comics",
                items: [],
                item_count: 4,
                library_collections: [
                  {
                    collection_db_id: 1,
                    collection_key: "intent:first",
                    title: "First picks",
                    item_count: 2,
                    origin: "intent_llm",
                    pinned_home: false,
                    match_rules: { item_ids: ["one"] },
                  },
                ],
              }
            : null,
          hasDirectory: directoryReady,
          isLoading: !directoryReady,
          isRefreshing: false,
          failure: null,
        },
        actions: { refresh: vi.fn(async () => undefined) },
      });
      mocks.library.mockReturnValue({
        data: {
          items: [],
          hasContent: false,
          hasState: false,
          isLoading: true,
          isRefreshing: false,
          failure: null,
        },
        actions: { refresh: vi.fn(async () => undefined) },
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const view = render(
        <QueryClientProvider client={client}>
          <ComicLibraryScreen embeddedInLibraryPager />
        </QueryClientProvider>,
      );

      expect(screen.getByTestId("comic-library-loading")).toBeTruthy();
      expect(screen.queryByTestId("mobile-library-skeleton-row")).toBeNull();
      expect(screen.getByLabelText("Search comics")).toBeTruthy();
      expect(screen.getByLabelText("Refresh")).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Add files"));
      expect(mocks.chooseFiles).toHaveBeenCalledExactlyOnceWith("comic");
      expect(screen.queryByLabelText("All collections, 0 items")).toBeNull();
      if (directoryReady) {
        expect(screen.getByLabelText(/All collections, Loading/)).toBeTruthy();
        expect(screen.getByLabelText("First picks, 2 items")).toBeTruthy();
      }

      view.unmount();
      client.clear();
    },
  );

  it("filters the unified comic grid by search and collection", async () => {
    const items = [
      {
        id: "one",
        source_id: "comic:one:0",
        title: "First Comic",
        format: "cbz",
        page_count: 4,
      },
      {
        id: "two",
        source_id: "comic:two:0",
        title: "Second Comic",
        format: "zip",
        page_count: 8,
      },
    ];
    mocks.collections.mockReturnValue({
      data: {
        source: {
          source_db_id: 1,
          source_id: "builtin:visual-reading:local",
          source_type: "visual-reading",
          title: "Comics",
          items: [],
          item_count: 0,
          library_collections: [
            {
              collection_db_id: 1,
              collection_key: "intent:first",
              title: "First picks",
              item_count: 1,
              origin: "intent_llm",
              pinned_home: false,
              match_rules: { item_ids: ["one"] },
            },
          ],
        },
        hasDirectory: true,
        isLoading: false,
        isRefreshing: false,
        failure: null,
      },
      actions: { refresh: vi.fn(async () => undefined) },
    });
    mocks.library.mockReturnValue({
      data: {
        items,
        hasContent: true,
        hasState: true,
        isLoading: false,
        isRefreshing: false,
        failure: null,
      },
      actions: { refresh: vi.fn(async () => undefined) },
    });
    mocks.getJob.mockResolvedValue({ job: null });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ComicLibraryScreen />
      </QueryClientProvider>,
    );

    expect(
      screen.UNSAFE_getAllByType("ComicLibraryCard" as never),
    ).toHaveLength(2);
    expect(screen.getByLabelText("All collections, 2 items")).toBeTruthy();
    expect(screen.queryByText("2 items")).toBeNull();
    fireEvent.changeText(screen.getByLabelText("Search comics"), "second");
    expect(
      screen.UNSAFE_getAllByType("ComicLibraryCard" as never),
    ).toHaveLength(1);
    expect(
      screen.UNSAFE_getByType("ComicLibraryCard" as never).props.item.id,
    ).toBe("two");

    fireEvent.press(screen.getByLabelText("Clear library search"));
    fireEvent.press(screen.getByLabelText("First picks, 1 item"));
    expect(
      screen.UNSAFE_getAllByType("ComicLibraryCard" as never),
    ).toHaveLength(1);
    expect(
      screen.UNSAFE_getByType("ComicLibraryCard" as never).props.item.id,
    ).toBe("one");
    expect(screen.queryByText("Recently read")).toBeNull();
    expect(screen.queryByText("Problem files")).toBeNull();

    view.unmount();
    client.clear();
  });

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
    mocks.collections.mockReturnValue({
      data: {
        source: null,
        hasDirectory: true,
        isLoading: false,
        isRefreshing: false,
        failure: null,
      },
      actions: { refresh: vi.fn(async () => undefined) },
    });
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
        <ComicLibraryScreen
          activeInLibraryPager={false}
          embeddedInLibraryPager
        />
      </QueryClientProvider>,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mocks.getJob).not.toHaveBeenCalled();

    view.rerender(
      <QueryClientProvider client={client}>
        <ComicLibraryScreen activeInLibraryPager embeddedInLibraryPager />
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
