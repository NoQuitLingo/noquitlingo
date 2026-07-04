import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { Check, Headphones, Loader2, Plus, Search } from "lucide-react";

import * as podcastApi from "../../api/podcast";

type NotifyType = "success" | "error" | "info";

interface PodcastCategory {
  id: string;
  name: string;
}

interface PodcastSearchItem {
  itunes_id: number;
  title: string;
  author?: string;
  genre?: string;
  episode_count: number;
  rss_url?: string;
  is_subscribed?: boolean;
  artwork_url?: string;
}

interface PodcastChannelDiscoveryApi {
  getCategories: () => Promise<PodcastCategory[]>;
  getTrendingPodcasts: (options?: {
    category?: string;
  }) => Promise<PodcastSearchItem[]>;
  searchPodcasts: (
    query: string,
    options?: { category?: string },
  ) => Promise<PodcastSearchItem[]>;
  subscribeToPodcast: (rssUrl: string) => Promise<unknown>;
}

const defaultPodcastDiscoveryApi: PodcastChannelDiscoveryApi = {
  getCategories: podcastApi.getCategories as PodcastChannelDiscoveryApi["getCategories"],
  getTrendingPodcasts:
    podcastApi.getTrendingPodcasts as PodcastChannelDiscoveryApi["getTrendingPodcasts"],
  searchPodcasts: podcastApi.searchPodcasts as PodcastChannelDiscoveryApi["searchPodcasts"],
  subscribeToPodcast:
    podcastApi.subscribeToPodcast as PodcastChannelDiscoveryApi["subscribeToPodcast"],
};

const NETWORK_REQUIRED_MESSAGE =
  "Podcast discovery needs a network connection. Local playlists, favorites, OPML feeds, and downloaded episodes are still available.";

const isNetworkUnavailable = () =>
  typeof navigator !== "undefined" &&
  typeof navigator.onLine === "boolean" &&
  navigator.onLine === false;

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  return "Unknown error";
};

interface PodcastChannelDiscoveryProps {
  compact?: boolean;
  initialQuery?: string;
  api?: PodcastChannelDiscoveryApi;
  onQuerySubmit?: (query: string) => void;
  onNotify?: (message: string, type: NotifyType) => void;
  onPreview?: (podcast: PodcastSearchItem) => Promise<void> | void;
}

export default function PodcastChannelDiscovery({
  compact = false,
  initialQuery = "",
  api = defaultPodcastDiscoveryApi,
  onQuerySubmit,
  onNotify,
  onPreview,
}: PodcastChannelDiscoveryProps) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<PodcastSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [subscribing, setSubscribing] = useState<Record<number, boolean>>({});
  const [subscribed, setSubscribed] = useState<Record<number, boolean>>({});
  const [categories, setCategories] = useState<PodcastCategory[]>([]);
  const [selectedCategory, setSelectedCategory] =
    useState<PodcastCategory | null>(null);
  const [trending, setTrending] = useState<PodcastSearchItem[]>([]);
  const [previewing, setPreviewing] = useState<number | null>(null);
  const [networkUnavailable, setNetworkUnavailable] =
    useState(isNetworkUnavailable);
  const networkNoticeShownRef = useRef(false);

  const notifyNetworkUnavailable = useCallback(() => {
    setNetworkUnavailable(true);
    if (networkNoticeShownRef.current) return;
    networkNoticeShownRef.current = true;
    onNotify?.(NETWORK_REQUIRED_MESSAGE, "info");
  }, [onNotify]);

  const ensureNetworkAvailable = useCallback(() => {
    if (isNetworkUnavailable()) {
      notifyNetworkUnavailable();
      return false;
    }
    setNetworkUnavailable(false);
    networkNoticeShownRef.current = false;
    return true;
  }, [notifyNetworkUnavailable]);

  useEffect(() => {
    const handleOnline = () => {
      setNetworkUnavailable(false);
      networkNoticeShownRef.current = false;
    };
    const handleOffline = () => {
      notifyNetworkUnavailable();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [notifyNetworkUnavailable]);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    if (!ensureNetworkAvailable()) {
      setCategories([]);
      return;
    }
    void api
      .getCategories()
      .then((data) => {
        setCategories(Array.isArray(data) ? data : []);
      })
      .catch((error) => {
        onNotify?.(
          `Failed to load categories: ${getErrorMessage(error)}`,
          "error",
        );
      });
  }, [api, ensureNetworkAvailable, onNotify]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed) {
      void performSearch(trimmed);
    } else {
      void loadTrending();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCategory]);

  async function loadTrending() {
    if (!ensureNetworkAvailable()) {
      setLoading(false);
      setTrending([]);
      return;
    }
    try {
      setLoading(true);
      const data = (await api.getTrendingPodcasts({
        category: selectedCategory?.id,
      })) as PodcastSearchItem[];
      setTrending(Array.isArray(data) ? data : []);
    } catch (error) {
      onNotify?.(`Failed to load trending: ${getErrorMessage(error)}`, "error");
    } finally {
      setLoading(false);
    }
  }

  async function performSearch(searchQuery: string) {
    if (!ensureNetworkAvailable()) {
      setLoading(false);
      setResults([]);
      return;
    }
    try {
      setLoading(true);
      const data = (await api.searchPodcasts(searchQuery, {
        category: selectedCategory?.id,
      })) as PodcastSearchItem[];
      setResults(Array.isArray(data) ? data : []);
    } catch (error) {
      onNotify?.(`Search failed: ${getErrorMessage(error)}`, "error");
    } finally {
      setLoading(false);
    }
  }

  async function handleSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = query.trim();
    onQuerySubmit?.(trimmed);
    if (trimmed) {
      await performSearch(trimmed);
    } else {
      await loadTrending();
    }
  }

  async function handleSubscribe(
    e: MouseEvent<HTMLButtonElement>,
    podcast: PodcastSearchItem,
  ) {
    e.stopPropagation();
    if (!podcast.rss_url || subscribing[podcast.itunes_id]) return;
    if (!ensureNetworkAvailable()) return;

    try {
      setSubscribing((prev) => ({ ...prev, [podcast.itunes_id]: true }));
      await api.subscribeToPodcast(podcast.rss_url);
      setSubscribed((prev) => ({ ...prev, [podcast.itunes_id]: true }));
      onNotify?.(`Subscribed to ${podcast.title}`, "success");
    } catch (error) {
      onNotify?.(`Subscribe failed: ${getErrorMessage(error)}`, "error");
    } finally {
      setSubscribing((prev) => ({ ...prev, [podcast.itunes_id]: false }));
    }
  }

  async function handlePreview(podcast: PodcastSearchItem) {
    if (!onPreview) return;
    if (!podcast.rss_url) {
      onNotify?.("Cannot preview this podcast (missing RSS)", "error");
      return;
    }
    if (!ensureNetworkAvailable()) return;

    try {
      setPreviewing(podcast.itunes_id);
      await onPreview(podcast);
    } catch (error) {
      onNotify?.(`Preview failed: ${getErrorMessage(error)}`, "error");
    } finally {
      setPreviewing(null);
    }
  }

  const displayList = query.trim() ? results : trending;
  const isTrending = !query.trim();

  return (
    <div
      className={
        compact
          ? "space-y-4"
          : "space-y-8 animate-in slide-in-from-bottom-5 duration-700"
      }
    >
      <form onSubmit={handleSearch} className="flex gap-3 relative z-10">
        <div className="relative flex-1 group">
          {!compact ? (
            <div className="absolute inset-0 bg-action-primary-bg/20 blur-xl opacity-0 group-hover:opacity-30 transition-opacity duration-500 rounded-2xl pointer-events-none" />
          ) : null}
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-text-muted group-focus-within:text-action-primary-bg transition-colors" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search podcasts..."
            className={
              compact
                ? "w-full pl-12 pr-4 py-3 bg-surface-raised border border-border rounded-xl text-text-primary placeholder:text-text-muted"
                : "w-full pl-12 pr-4 py-3.5 bg-surface-card hover:bg-surface-raised backdrop-blur-md border border-border rounded-2xl focus:border-action-primary-bg/50 focus:outline-none focus:ring-1 focus:ring-action-primary-bg/50 text-text-primary placeholder:text-text-muted transition-all font-serif text-lg shadow-inner shadow-border/40"
            }
          />
        </div>
        <button
          type="submit"
          disabled={loading || networkUnavailable}
          className={
            compact
              ? "px-4 py-3 flex items-center justify-center bg-action-primary-bg text-text-inverse rounded-xl disabled:opacity-50"
              : "w-14 h-auto flex items-center justify-center bg-action-primary-bg text-text-inverse rounded-2xl hover:bg-action-primary-bg/90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          }
        >
          {loading ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <Search className="w-5 h-5" />
          )}
        </button>
      </form>

      {categories.length > 0 ? (
        <div className="flex gap-2 overflow-x-auto pb-2 -mx-2 px-2 md:mx-0 md:px-0 md:flex-wrap custom-scrollbar">
          <button
            onClick={() => setSelectedCategory(null)}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all border ${
              !selectedCategory
                ? "bg-action-primary-bg text-text-inverse border-action-primary-bg"
                : "bg-surface-card border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"
            }`}
          >
            All
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setSelectedCategory(cat)}
              className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all border ${
                selectedCategory?.id === cat.id
                  ? "bg-action-primary-bg text-text-inverse border-action-primary-bg"
                  : "bg-surface-card border-border text-text-secondary hover:text-text-primary hover:bg-surface-raised"
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      ) : null}

      <div className="space-y-4">
        {loading ? (
          <div className="py-12 text-center flex flex-col items-center gap-3">
            <Loader2 className="w-8 h-8 animate-spin text-action-primary-bg" />
            <span className="text-xs font-mono uppercase tracking-widest text-text-muted">
              Searching iTunes...
            </span>
          </div>
        ) : networkUnavailable ? (
          <div className="text-center py-12 border border-dashed border-border rounded-2xl">
            <p className="text-text-muted text-sm">
              Podcast discovery needs a network connection. Your local podcast
              library is still available.
            </p>
          </div>
        ) : displayList.length > 0 ? (
          <>
            <h2
              className={
                compact
                  ? "text-lg font-bold text-text-primary"
                  : "text-2xl font-bold font-serif text-text-primary flex items-center gap-3 mb-6"
              }
            >
              {!compact ? (
                <span className="w-1.5 h-8 bg-action-primary-bg rounded-full" />
              ) : null}
              {isTrending
                ? selectedCategory
                  ? `Trending in ${selectedCategory.name}`
                  : "Trending Podcasts"
                : "Search Results"}
            </h2>
            <div
              className={`grid gap-3 ${
                compact
                  ? "grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
                  : "grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
              }`}
            >
              {displayList.map((podcast) => (
                <div
                  key={podcast.itunes_id}
                  onClick={() => void handlePreview(podcast)}
                  className={`group relative flex h-full w-full flex-col gap-2.5 p-3 bg-surface-card/95 border border-border rounded-xl transition-all ${
                    onPreview
                      ? "hover:border-action-primary-bg/30 cursor-pointer"
                      : ""
                  }`}
                >
                  <div className="flex justify-center">
                    {podcast.artwork_url ? (
                      <img
                        src={podcast.artwork_url}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="h-20 w-20 rounded-md object-cover border border-border shadow-sm"
                      />
                    ) : (
                      <div className="h-20 w-20 rounded-md bg-surface-raised flex items-center justify-center border border-border">
                        <Headphones className="w-6 h-6 text-text-muted" />
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 text-center">
                    <h3
                      className="text-sm font-semibold text-text-primary line-clamp-2 leading-snug min-h-[2.4rem]"
                      title={podcast.title}
                    >
                      {podcast.title}
                    </h3>
                    <p className="text-xs text-text-muted line-clamp-1 mt-1 min-h-[1rem]">
                      {podcast.author || "Unknown author"}
                    </p>
                    <div className="mt-1.5 min-h-[1.2rem]">
                      <span className="text-[10px] text-text-muted uppercase tracking-wide">
                        {podcast.episode_count > 0
                          ? `${podcast.episode_count} episodes`
                          : podcast.genre || "podcast"}
                      </span>
                    </div>
                  </div>

                  <button
                    onClick={(e) => void handleSubscribe(e, podcast)}
                    disabled={
                      !podcast.rss_url ||
                      subscribing[podcast.itunes_id] ||
                      subscribed[podcast.itunes_id] ||
                      podcast.is_subscribed
                    }
                    className={`relative z-10 mt-auto inline-flex w-full items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all border ${
                      subscribed[podcast.itunes_id] || podcast.is_subscribed
                        ? "bg-status-success-fg/10 text-status-success-fg border-status-success-fg/20 cursor-default"
                        : "bg-surface-card text-text-secondary border-border hover:bg-action-primary-bg hover:text-text-inverse hover:border-action-primary-bg"
                    } disabled:opacity-50`}
                  >
                    {subscribing[podcast.itunes_id] ||
                    previewing === podcast.itunes_id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : subscribed[podcast.itunes_id] ||
                      podcast.is_subscribed ? (
                      <>
                        <Check className="w-3 h-3" />
                        Added
                      </>
                    ) : (
                      <>
                        <Plus className="w-3 h-3" />
                        Add
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="text-center py-12 border border-dashed border-border rounded-2xl">
            <p className="text-text-muted text-sm">
              {query.trim()
                ? `No results found for "${query}"`
                : "No channels found"}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
