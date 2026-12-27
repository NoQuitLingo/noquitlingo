import "@testing-library/jest-dom/vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PodcastChannelDiscovery from "./PodcastChannelDiscovery";
vi.mock("../CachedImage", () => import("../../test/uncachedImageViewMock"));

const SEARCH_PLACEHOLDER = "Search podcasts or paste a feed link…";

const setOnline = (online: boolean) => {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: online,
  });
};

const createApi = () => ({
  getCategories: vi
    .fn()
    .mockResolvedValue([
      { id: "education", slug: "education", name: "Education" },
    ]),
  getTrendingPodcasts: vi.fn().mockResolvedValue([]),
  searchPodcasts: vi.fn().mockResolvedValue([
    {
      itunes_id: 1,
      title: "Science English",
      author: "NoQuitLingo",
      episode_count: 12,
      rss_url: "https://example.test/feed.xml",
      artwork_url: "https://example.test/search-artwork.jpg",
      categories: [{ slug: "education", name: "Education" }],
      is_subscribed: false,
    },
  ]),
  subscribeToPodcast: vi.fn().mockResolvedValue({}),
});

describe("PodcastChannelDiscovery network behavior", () => {
  afterEach(() => {
    setOnline(true);
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("keeps Local-Only discovery on the page but skips network requests while offline", async () => {
    setOnline(false);
    const api = createApi();
    const onNotify = vi.fn();

    render(<PodcastChannelDiscovery api={api} onNotify={onNotify} />);

    expect(
      await screen.findByText(
        "Podcast discovery needs a network connection. Your local podcast library is still available.",
      ),
    ).toBeInTheDocument();
    expect(api.getCategories).not.toHaveBeenCalled();
    expect(api.getTrendingPodcasts).not.toHaveBeenCalled();
    expect(onNotify).toHaveBeenCalledWith(
      expect.stringContaining("Podcast discovery needs a network connection"),
      "info",
    );
  });

  it("does not flash loading or an empty state for a fast discovery read", async () => {
    vi.useFakeTimers();
    const api = createApi();
    let finish!: (value: []) => void;
    api.getTrendingPodcasts.mockImplementation(
      () =>
        new Promise<[]>((resolve) => {
          finish = resolve;
        }),
    );
    render(<PodcastChannelDiscovery api={api} />);

    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText("No channels found")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toBeEnabled();

    await act(async () => {
      finish([]);
    });
    expect(screen.getByText("No channels found")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows feedback for a slow read and removes it as soon as results arrive", async () => {
    vi.useFakeTimers();
    const api = createApi();
    let finish!: (value: []) => void;
    api.getTrendingPodcasts.mockImplementation(
      () =>
        new Promise<[]>((resolve) => {
          finish = resolve;
        }),
    );
    render(<PodcastChannelDiscovery api={api} />);

    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByRole("status")).toHaveTextContent("Searching podcasts…");
    expect(screen.queryByText("No channels found")).not.toBeInTheDocument();

    await act(async () => {
      finish([]);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("No channels found")).toBeInTheDocument();
  });

  it("retries the category rail without submitting the draft or replacing results", async () => {
    const api = createApi();
    const retrying =
      Promise.withResolvers<{ id: string; slug: string; name: string }[]>();
    api.getCategories
      .mockRejectedValueOnce(new Error("category read failed"))
      .mockReturnValueOnce(retrying.promise);
    render(<PodcastChannelDiscovery api={api} initialQuery="science" />);
    const result = await screen.findByText("Science English");
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(retry).toHaveAccessibleDescription(
      "We couldn't load podcast categories. Try again.",
    );
    const search = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    fireEvent.change(search, { target: { value: "new draft" } });
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    await waitFor(() => expect(api.getCategories).toHaveBeenCalledTimes(2));
    await act(async () =>
      retrying.resolve([{ id: "edu", slug: "education", name: "Education" }]),
    );
    expect(screen.getByRole("button", { name: "Education" })).toBeVisible();
    expect(retry).not.toBeInTheDocument();
    expect(screen.getByText("Science English")).toBe(result);
    expect(search).toHaveValue("new draft");
    expect(api.searchPodcasts).toHaveBeenCalledOnce();
  });

  it("shows only known episode counts and keeps explicit tags in discovery cards", async () => {
    const api = createApi();
    api.getTrendingPodcasts.mockResolvedValue([
      {
        title: "Counted",
        episode_count: 12,
        rss_url: "https://example.test/counted",
      },
      {
        title: "Unknown count",
        explicit: true,
        rss_url: "https://example.test/uncounted",
      },
      {
        title: "Zero count",
        episode_count: 0,
        rss_url: "https://example.test/zero",
      },
    ]);
    render(<PodcastChannelDiscovery api={api} />);

    expect(await screen.findByText("12 EPS")).toBeInTheDocument();
    expect(screen.getByText("EXPLICIT")).toBeInTheDocument();
    expect(screen.queryByText("NEW")).not.toBeInTheDocument();
    expect(screen.queryByText("0 EPS")).not.toBeInTheDocument();
  });

  it("uses the discovery API when the device is online", async () => {
    setOnline(true);
    const api = createApi();

    render(<PodcastChannelDiscovery api={api} />);

    await waitFor(() => expect(api.getTrendingPodcasts).toHaveBeenCalled());

    fireEvent.change(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), {
      target: { value: "science" },
    });
    fireEvent.submit(
      screen.getByPlaceholderText(SEARCH_PLACEHOLDER).closest("form")!,
    );

    await waitFor(() =>
      expect(api.searchPodcasts).toHaveBeenCalledWith("science", {
        category: undefined,
      }),
    );
    expect(await screen.findByText("Science English")).toBeInTheDocument();
    expect(
      (await screen.findByAltText("Science English")).getAttribute("src"),
    ).toBe("https://example.test/search-artwork.jpg");
  });

  it("parses a submitted RSS URL instead of sending it to discovery", async () => {
    setOnline(true);
    const api = createApi();
    let finishParsing: (() => void) | undefined;
    const onFeedUrlSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishParsing = resolve;
        }),
    );

    render(
      <PodcastChannelDiscovery api={api} onFeedUrlSubmit={onFeedUrlSubmit} />,
    );

    await waitFor(() => expect(api.getTrendingPodcasts).toHaveBeenCalled());
    fireEvent.change(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), {
      target: { value: "  https://feeds.example.test/show.xml  " },
    });
    fireEvent.submit(
      screen.getByPlaceholderText(SEARCH_PLACEHOLDER).closest("form")!,
    );

    expect(await screen.findByText("Opening podcast…")).toBeInTheDocument();
    expect(onFeedUrlSubmit).toHaveBeenCalledWith(
      "https://feeds.example.test/show.xml",
    );
    expect(api.searchPodcasts).not.toHaveBeenCalled();

    finishParsing?.();
    await waitFor(() =>
      expect(screen.queryByText("Opening podcast…")).not.toBeInTheDocument(),
    );
  });

  it("keeps malformed URL-shaped input out of discovery", async () => {
    setOnline(true);
    const api = createApi();
    const onFeedUrlSubmit = vi.fn();

    render(
      <PodcastChannelDiscovery api={api} onFeedUrlSubmit={onFeedUrlSubmit} />,
    );

    fireEvent.change(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), {
      target: { value: "feed://feeds.example.test/show.xml" },
    });
    fireEvent.submit(
      screen.getByPlaceholderText(SEARCH_PLACEHOLDER).closest("form")!,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter a complete podcast feed link that starts with http:// or https://.",
    );
    expect(onFeedUrlSubmit).not.toHaveBeenCalled();
    expect(api.searchPodcasts).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
  });

  it("prefers the active-backend Trending thumbnail over direct artwork", async () => {
    setOnline(true);
    const api = createApi();
    api.getTrendingPodcasts.mockResolvedValue([
      {
        title: "Backend Artwork Show",
        author: "NoQuitLingo",
        rss_url: "https://example.test/backend-artwork.xml",
        artwork_url: "https://provider.example/direct.jpg",
        artwork: {
          thumbnail_url: "/api/podcast/discovery/artwork?token=scoped-token",
          image_url: "https://provider.example/direct.jpg",
          version: null,
        },
        categories: [],
        is_subscribed: false,
      },
    ]);

    render(<PodcastChannelDiscovery api={api} />);

    const image = await screen.findByAltText("Backend Artwork Show");
    await waitFor(() => {
      const resolved = new URL(image.getAttribute("src")!, "http://localhost");
      expect(resolved.pathname).toBe("/api/podcast/discovery/artwork");
      expect(resolved.searchParams.get("token")).toBe("scoped-token");
      expect(image.getAttribute("src")).not.toContain("provider.example");
    });
  });

  it("limits concurrent Trending artwork requests and advances after completion", async () => {
    setOnline(true);
    const api = createApi();
    api.getTrendingPodcasts.mockResolvedValue(
      Array.from({ length: 8 }, (_, index) => ({
        itunes_id: index + 1,
        title: `Trending Podcast ${index}`,
        author: `Host ${index}`,
        episode_count: index + 1,
        rss_url: `https://example.test/trending-${index}.xml`,
        artwork_url: `https://example.test/trending-${index}.jpg`,
        categories: [],
        is_subscribed: false,
      })),
    );

    const { container } = render(<PodcastChannelDiscovery api={api} />);

    await screen.findByText("Trending Podcast 7");
    await waitFor(() => {
      expect(container.querySelectorAll("img[src]")).toHaveLength(3);
    });

    const initialImages =
      container.querySelectorAll<HTMLImageElement>("img[src]");
    fireEvent.error(initialImages[0]);

    await waitFor(() => {
      expect(container.querySelectorAll("img[src]")).toHaveLength(4);
    });

    fireEvent.load(initialImages[1]);

    await waitFor(() => {
      expect(container.querySelectorAll("img[src]")).toHaveLength(5);
    });
  });

  it("subscribes from the artwork action without opening the preview", async () => {
    setOnline(true);
    const api = createApi();
    api.getTrendingPodcasts.mockResolvedValue([
      {
        itunes_id: 7,
        title: "Library Style Podcast",
        author: "NoQuitLingo",
        episode_count: 24,
        rss_url: "https://example.test/library-style.xml",
        artwork_url: "https://example.test/artwork.jpg",
        categories: [],
        is_subscribed: false,
      },
    ]);
    const onPreview = vi.fn();

    render(<PodcastChannelDiscovery api={api} onPreview={onPreview} />);

    const subscribe = await screen.findByRole("button", {
      name: "Subscribe to Library Style Podcast",
    });
    expect(subscribe).toHaveClass("absolute", "end-2", "top-2");

    fireEvent.click(subscribe);

    await waitFor(() =>
      expect(api.subscribeToPodcast).toHaveBeenCalledWith(
        "https://example.test/library-style.xml",
        { title: "Library Style Podcast" },
      ),
    );
    expect(onPreview).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", {
        name: "Subscribed to Library Style Podcast",
      }),
    ).toBeDisabled();
  });

  it("uses stable category slugs", async () => {
    const api = createApi();
    api.getTrendingPodcasts.mockResolvedValue([
      {
        title: "Education Show",
        author: "NoQuitLingo",
        episode_count: 1,
        rss_url: "https://example.test/education.xml",
        categories: [{ slug: "education", name: "Education" }],
        is_subscribed: false,
      },
    ]);

    render(<PodcastChannelDiscovery api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Education" }));

    await waitFor(() =>
      expect(api.getTrendingPodcasts).toHaveBeenLastCalledWith({
        category: "education",
      }),
    );
    expect(screen.getByText("Trending in Education")).toBeInTheDocument();
  });

  it("retries Trending from its rate-limit alert instead of showing false emptiness", async () => {
    const api = createApi();
    api.getTrendingPodcasts.mockRejectedValueOnce({
      status: 429,
      details: { code: "discovery_rate_limited", retry_after: 10 },
    });

    render(<PodcastChannelDiscovery api={api} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The service is busy. Wait a moment.");
    expect(screen.queryByText("No channels found")).not.toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry.textContent).toBe("");
    expect(retry).toHaveAccessibleDescription(
      "The service is busy. Wait a moment.",
    );
    fireEvent.click(retry);
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveFocus();
    expect(await screen.findByText("No channels found")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps admitted search results and retries the failed query and category, not draft edits", async () => {
    const api = createApi();
    render(<PodcastChannelDiscovery api={api} initialQuery="science" />);
    expect(await screen.findByText("Science English")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Education" }));
    expect(await screen.findByText("Science English")).toBeInTheDocument();

    const input = screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
    api.searchPodcasts.mockRejectedValueOnce(new Error("Unavailable"));
    fireEvent.submit(input.closest("form")!);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("Science English")).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "history" } });
    api.searchPodcasts.mockResolvedValueOnce([]);
    fireEvent.click(retry);

    await waitFor(() =>
      expect(api.searchPodcasts).toHaveBeenLastCalledWith("science", {
        category: "education",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Science English")).not.toBeInTheDocument(),
    );
    expect(input).toHaveValue("history");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
