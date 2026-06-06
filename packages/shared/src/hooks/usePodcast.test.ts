import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  fetchNextPageMock,
  keepPreviousDataMock,
  podcastGetFeedMock,
  refetchMock,
  useInfiniteQueryMock,
} = vi.hoisted(() => ({
  fetchNextPageMock: vi.fn(),
  keepPreviousDataMock: vi.fn(),
  podcastGetFeedMock: vi.fn(),
  refetchMock: vi.fn(),
  useInfiniteQueryMock: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: keepPreviousDataMock,
  useInfiniteQuery: useInfiniteQueryMock,
  useMutation: vi.fn(),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: vi.fn() })),
}));

vi.mock("@lumoralingo/api", () => ({
  podcastApi: {
    getFeed: podcastGetFeedMock,
  },
  apiPost: vi.fn(),
}));

import { usePodcastFeedDetailQuery } from "./usePodcast";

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
