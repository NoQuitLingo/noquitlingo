import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const {
  fetchNextPageMock,
  invalidateQueriesMock,
  keepPreviousDataMock,
  podcastGetCategoriesMock,
  podcastGetFeedMock,
  podcastGetTrendingMock,
  podcastSearchMock,
  refetchMock,
  setQueryDataMock,
  useInfiniteQueryMock,
  useMutationMock,
  useQueryMock,
  ApiErrorMock,
} = vi.hoisted(() => {
  class MockApiError extends Error {
    status: number;
    details: unknown;

    constructor(status: number, message: string, details?: unknown) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.details = details;
    }
  }

  return {
    fetchNextPageMock: vi.fn(),
    invalidateQueriesMock: vi.fn(),
    keepPreviousDataMock: vi.fn(),
    podcastGetCategoriesMock: vi.fn(),
    podcastGetFeedMock: vi.fn(),
    podcastGetTrendingMock: vi.fn(),
    podcastSearchMock: vi.fn(),
    refetchMock: vi.fn(),
    setQueryDataMock: vi.fn(),
    useInfiniteQueryMock: vi.fn(),
    useMutationMock: vi.fn(),
    useQueryMock: vi.fn(),
    ApiErrorMock: MockApiError,
  };
});

vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: keepPreviousDataMock,
  useInfiniteQuery: useInfiniteQueryMock,
  useMutation: useMutationMock,
  useQuery: useQueryMock,
  useQueryClient: vi.fn(() => ({
    invalidateQueries: invalidateQueriesMock,
    setQueryData: setQueryDataMock,
  })),
}));

vi.mock("@noquitlingo/api", () => ({
  ApiError: ApiErrorMock,
  authService: { captureRuntimeGuard: () => () => true },
  podcastApi: {
    getCategories: podcastGetCategoriesMock,
    getFeed: podcastGetFeedMock,
    getTrending: podcastGetTrendingMock,
    search: podcastSearchMock,
  },
  apiPost: vi.fn(),
}));

import {
  usePodcastCategories,
  usePodcastFeedDetailQuery,
  usePodcastMutations,
  usePodcastSearch,
  useTrendingPodcasts,
} from "./usePodcast";

describe("podcast discovery queries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useQueryMock.mockImplementation((options: any) => ({
      data: [],
      isLoading: false,
      error: null,
      options,
    }));
  });

  it("scopes categories to the active account and keeps them fresh", async () => {
    usePodcastCategories({ scopeKey: "mobile-account-a" });

    const options = useQueryMock.mock.calls[0]?.[0];
    expect(options.queryKey).toEqual([
      "podcast",
      "mobile-account-a",
      "categories",
    ]);
    expect(options.staleTime).toBe(1000 * 60 * 60);

    await options.queryFn();
    expect(podcastGetCategoriesMock).toHaveBeenCalledTimes(1);
  });

  it("includes category selection in search and trending cache keys", async () => {
    usePodcastSearch("speech", {
      scopeKey: "mobile-account-a",
      limit: 12,
      category: "1304",
    });
    useTrendingPodcasts(20, {
      scopeKey: "mobile-account-a",
      category: "1304",
    });

    const searchOptions = useQueryMock.mock.calls[0]?.[0];
    const trendingOptions = useQueryMock.mock.calls[1]?.[0];
    expect(searchOptions.queryKey).toEqual([
      "podcast",
      "mobile-account-a",
      "search",
      "speech",
      12,
      "1304",
    ]);
    expect(trendingOptions.queryKey).toEqual([
      "podcast",
      "mobile-account-a",
      "trending",
      20,
      "1304",
    ]);

    expect(trendingOptions.staleTime).toBe(5 * 60_000);
    expect(trendingOptions.gcTime).toBe(30 * 60_000);
    await searchOptions.queryFn();
    await trendingOptions.queryFn();
    expect(podcastSearchMock).toHaveBeenCalledWith("speech", 12, "1304");
    expect(podcastGetTrendingMock).toHaveBeenCalledWith(20, "1304");
  });

  it("returns semantic discovery error state without product copy", () => {
    useQueryMock.mockReturnValue({
      data: [],
      isLoading: false,
      error: new Error(
        "Request failed for https://user:secret@example.com/podcasts",
      ),
    });

    const result = usePodcastSearch("speech");

    expect(result.hasError).toBe(true);
    expect(result).not.toHaveProperty("error");
  });

  it("keeps bounded discovery codes while replacing backend messages", () => {
    useQueryMock.mockReturnValue({
      data: [],
      isLoading: false,
      error: new ApiErrorMock(429, "provider quota for private endpoint", {
        code: "discovery_rate_limited",
        retry_after: 30,
      }),
    });

    const result = useTrendingPodcasts();

    expect(result).toMatchObject({
      hasError: true,
      errorCode: "discovery_rate_limited",
      retryAfter: 30,
    });
    expect(result).not.toHaveProperty("error");
  });
});

describe("usePodcastFeedDetailQuery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    podcastGetFeedMock.mockResolvedValue({
      feed: { id: 7, title: "Daily Demo" },
      episodes: [],
      is_subscribed: true,
      total_episodes: 0,
    });
    useInfiniteQueryMock.mockImplementation((options: any) => ({
      data: undefined,
      isLoading: false,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      error: null,
      refetch: refetchMock,
      fetchNextPage: fetchNextPageMock,
      options,
    }));
  });

  it("includes progress filter in the feed query key and request", async () => {
    usePodcastFeedDetailQuery(7, "  focus  ", 50, {
      scopeKey: "mobile-account-a",
      progressFilter: "unfinished",
    } as any);

    const options = useInfiniteQueryMock.mock.calls[0]?.[0];
    expect(options.queryKey).toContainEqual({
      query: "focus",
      limit: 50,
      progressFilter: "unfinished",
    });

    await options.queryFn({ pageParam: 25 });

    expect(podcastGetFeedMock).toHaveBeenLastCalledWith(
      7,
      50,
      25,
      "focus",
      "unfinished",
    );
  });

  it("keeps previous feed detail data while query keys change", () => {
    usePodcastFeedDetailQuery(7, "focus", 50, {
      scopeKey: "mobile-account-a",
      progressFilter: "finished",
    } as any);

    const options = useInfiniteQueryMock.mock.calls[0]?.[0];

    expect(options.placeholderData).toBe(keepPreviousDataMock);
  });
});

describe("usePodcastMutations", () => {
  let renderer: ReactTestRenderer;
  let actions: ReturnType<typeof usePodcastMutations>;
  function Consumer({ scopeKey }: { scopeKey: string }) {
    actions = usePodcastMutations({ scopeKey });
    return null;
  }
  function mountMutations() {
    act(() => {
      renderer = create(
        React.createElement(Consumer, { scopeKey: "mobile-account-a" }),
      );
    });
  }
  afterEach(() => {
    act(() => renderer?.unmount());
  });
  beforeEach(() => {
    vi.clearAllMocks();
    useMutationMock.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    });
  });

  it("updates the scoped subscription cache before refreshing it", () => {
    const invalidation = Promise.resolve();
    invalidateQueriesMock.mockReturnValue(invalidation);

    mountMutations();

    const subscribeOptions = useMutationMock.mock.calls[0]?.[0];
    const unsubscribeOptions = useMutationMock.mock.calls[1]?.[0];
    const subscribedFeed = {
      id: 7,
      title: "Daily Demo",
      rss_url: "https://example.com/feed.xml",
    };

    expect(
      subscribeOptions.onSuccess(subscribedFeed, { isCurrent: () => true }),
    ).toBeUndefined();
    expect(invalidateQueriesMock).toHaveBeenCalledWith({
      queryKey: ["podcast", "mobile-account-a", "subscriptions"],
    });
    expect(setQueryDataMock).toHaveBeenNthCalledWith(
      1,
      ["podcast", "mobile-account-a", "subscriptions"],
      expect.any(Function),
    );
    expect(setQueryDataMock.mock.calls[0]?.[1]([])).toEqual([subscribedFeed]);

    expect(
      unsubscribeOptions.onSuccess(
        { success: true },
        { feed: subscribedFeed, isCurrent: () => true },
      ),
    ).toBeUndefined();
    expect(
      setQueryDataMock.mock.calls[1]?.[1]([
        subscribedFeed,
        { id: 8, title: "Keep", rss_url: "https://example.com/keep.xml" },
      ]),
    ).toEqual([
      { id: 8, title: "Keep", rss_url: "https://example.com/keep.xml" },
    ]);
  });

  it("keeps bound mutation actions stable without freezing scoped mutation options", async () => {
    mountMutations();
    const first = actions;
    act(() => {
      renderer.update(
        React.createElement(Consumer, { scopeKey: "mobile-account-b" }),
      );
    });
    expect(actions.unsubscribe).toBe(first.unsubscribe);
    expect(actions.addFavorite).toBe(first.addFavorite);
    expect(actions.removeFavorite).toBe(first.removeFavorite);
    await actions.unsubscribe(7, "Example");
    expect(
      useMutationMock.mock.results.at(-1)?.value.mutateAsync,
    ).toHaveBeenCalledWith({
      feed: { id: 7, title: "Example" },
      isCurrent: expect.any(Function),
    });
    useMutationMock.mock.calls.at(-3)?.[0].onSuccess(undefined, {
      feed: { id: 7 },
      isCurrent: () => true,
    });
    expect(invalidateQueriesMock).toHaveBeenLastCalledWith({
      queryKey: ["podcast", "mobile-account-b", "subscriptions"],
    });
  });

  it("keeps favorite mutations pending until favorite queries refresh", () => {
    const invalidation = Promise.resolve();
    invalidateQueriesMock.mockReturnValue(invalidation);

    mountMutations();

    const addFavoriteOptions = useMutationMock.mock.calls[2]?.[0];
    const removeFavoriteOptions = useMutationMock.mock.calls[3]?.[0];

    expect(
      addFavoriteOptions.onSuccess(undefined, {
        episode: { id: 42, title: "Favorite episode" },
        isCurrent: () => true,
      }),
    ).toBe(invalidation);
    expect(
      removeFavoriteOptions.onSuccess(undefined, {
        episode: { id: 42, title: "Favorite episode" },
        isCurrent: () => true,
      }),
    ).toBe(invalidation);
    expect(invalidateQueriesMock).toHaveBeenNthCalledWith(1, {
      queryKey: ["podcast", "mobile-account-a", "favorites"],
    });
    expect(invalidateQueriesMock).toHaveBeenNthCalledWith(2, {
      queryKey: ["podcast", "mobile-account-a", "favorites"],
    });
  });
});

describe("podcast discovery query errors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useQueryMock.mockImplementation((options: any) => ({
      data: undefined,
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: refetchMock,
      options,
    }));
  });

  it("returns typed discovery error details and revisions query keys", () => {
    const error = new ApiErrorMock(429, "Rate limited", {
      code: "discovery_rate_limited",
      retry_after: 12,
    });
    useQueryMock.mockReturnValueOnce({
      data: [],
      isLoading: false,
      error,
      options: {},
    });

    const result = usePodcastSearch("science", {
      scopeKey: "account-a",
    });
    const options = useQueryMock.mock.calls[0]?.[0];

    expect(options.queryKey).toEqual([
      "podcast",
      "account-a",
      "search",
      "science",
      null,
      null,
    ]);
    expect(result.errorCode).toBe("discovery_rate_limited");
    expect(result.retryAfter).toBe(12);
    expect(result.hasError).toBe(true);
  });
});
