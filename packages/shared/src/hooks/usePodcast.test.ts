import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  fetchNextPageMock,
  invalidateQueriesMock,
  keepPreviousDataMock,
  podcastGetFeedMock,
  refetchMock,
  useInfiniteQueryMock,
  useMutationMock,
} = vi.hoisted(() => ({
  fetchNextPageMock: vi.fn(),
  invalidateQueriesMock: vi.fn(),
  keepPreviousDataMock: vi.fn(),
  podcastGetFeedMock: vi.fn(),
  refetchMock: vi.fn(),
  useInfiniteQueryMock: vi.fn(),
  useMutationMock: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: keepPreviousDataMock,
  useInfiniteQuery: useInfiniteQueryMock,
  useMutation: useMutationMock,
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: invalidateQueriesMock })),
}));

vi.mock("@lumoralingo/api", () => ({
  podcastApi: {
    getFeed: podcastGetFeedMock,
  },
  apiPost: vi.fn(),
}));

import { usePodcastFeedDetailQuery, usePodcastMutations } from "./usePodcast";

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
  beforeEach(() => {
    vi.clearAllMocks();
    useMutationMock.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    });
  });

  it("keeps favorite mutations pending until favorite queries refresh", () => {
    const invalidation = Promise.resolve();
    invalidateQueriesMock.mockReturnValue(invalidation);

    usePodcastMutations({ scopeKey: "mobile-account-a" });

    const addFavoriteOptions = useMutationMock.mock.calls[2]?.[0];
    const removeFavoriteOptions = useMutationMock.mock.calls[3]?.[0];

    expect(addFavoriteOptions.onSuccess()).toBe(invalidation);
    expect(removeFavoriteOptions.onSuccess()).toBe(invalidation);
    expect(invalidateQueriesMock).toHaveBeenNthCalledWith(1, {
      queryKey: ["podcast", "mobile-account-a", "favorites"],
    });
    expect(invalidateQueriesMock).toHaveBeenNthCalledWith(2, {
      queryKey: ["podcast", "mobile-account-a", "favorites"],
    });
  });
});
