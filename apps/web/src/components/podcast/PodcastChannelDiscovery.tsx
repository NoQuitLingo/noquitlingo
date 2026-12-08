import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from "react";
import { Check, Headphones, Loader2, Plus, Search } from "lucide-react";
import {
  authService,
  type PodcastCategory,
  type PodcastDiscoveryEntry,
} from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { classifyPodcastSearchInput } from "@lumoralingo/shared";

import * as podcastApi from "../../api/podcast";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { libraryCoverQuickActionClass } from "../library/libraryHubStyles";
import PodcastArtworkImage from "./PodcastArtworkImage";
import { CoverRevealPlaceholder } from "../ui/CoverRevealPlaceholder";
import { RetryIconButton } from "../ui/RetryIconButton";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import {
  podcastCategorySnapshot,
  podcastTrendingSnapshot,
  usePodcastDiscoverySnapshot,
} from "../../lib/podcastDiscoverySnapshots";
import offlineStarterShows from "./offlineStarterShows.json";
import "../ui/navigationEntrance.css";

type NotifyType = "success" | "error" | "info";
type PodcastSearchItem = PodcastDiscoveryEntry;

type DiscoveryRequest = { query?: string; category: PodcastCategory | null };
type DiscoveryRead = {
  request: DiscoveryRequest;
  items?: PodcastSearchItem[];
  pending: boolean;
  error?: string;
};

interface PodcastChannelDiscoveryApi {
  getCategories: () => Promise<PodcastCategory[]>;
  getTrendingPodcasts: (options?: {
    category?: string;
  }) => Promise<PodcastSearchItem[]>;
  searchPodcasts: (
    query: string,
    options?: { category?: string },
  ) => Promise<PodcastSearchItem[]>;
  subscribeToPodcast: (
    rssUrl: string,
    target?: { title: string },
  ) => Promise<unknown>;
}

const defaultPodcastDiscoveryApi: PodcastChannelDiscoveryApi = {
  getCategories: podcastApi.getCategories,
  getTrendingPodcasts: podcastApi.getTrendingPodcasts,
  searchPodcasts: podcastApi.searchPodcasts,
  subscribeToPodcast: podcastApi.subscribeToPodcast,
};

const isNetworkUnavailable = () =>
  typeof navigator !== "undefined" &&
  typeof navigator.onLine === "boolean" &&
  navigator.onLine === false;

const getDiscoveryErrorMessage = (error: unknown, operation: string): string =>
  resolveWebActionFailure(
    error,
    {
      titleDescriptor: describeMessage(
        "podcast:discovery.discoveryUnavailableTitle",
      ),
      messageDescriptor: describeMessage(
        "podcast:discovery.unavailableMessage",
      ),
    },
    { operation },
  ).message;

interface PodcastChannelDiscoveryProps {
  compact?: boolean;
  initialQuery?: string;
  api?: PodcastChannelDiscoveryApi;
  onQuerySubmit?: (query: string) => void;
  onNotify?: (message: string, type: NotifyType) => void;
  onPreview?: (podcast: PodcastSearchItem) => Promise<void> | void;
  onFeedUrlSubmit?: (rssUrl: string) => Promise<void> | void;
  onSubscribed?: () => void;
  showSubscribeSuccessNotice?: boolean;
}

export default function PodcastChannelDiscovery({
  compact = false,
  initialQuery = "",
  api = defaultPodcastDiscoveryApi,
  onQuerySubmit,
  onNotify: onNotifyProp,
  onPreview,
  onFeedUrlSubmit,
  onSubscribed,
  showSubscribeSuccessNotice = true,
}: PodcastChannelDiscoveryProps) {
  const { formatter, t } = useI18n();
  const notifyRef = useRef(onNotifyProp);
  useEffect(() => {
    notifyRef.current = onNotifyProp;
  }, [onNotifyProp]);
  const onNotify = useCallback((message: string, type: NotifyType) => {
    notifyRef.current?.(message, type);
  }, []);
  const requestSequence = useRef(0);
  useEffect(
    () => () => {
      requestSequence.current++;
    },
    [],
  );
  const [query, setQuery] = useState(initialQuery);
  const searchField = useRef<HTMLInputElement>(null);
  const discoveryFailureId = useId();
  const lastQueryProp = useRef(initialQuery);
  const [discovery, setDiscovery] = useState<DiscoveryRead>();
  const [resolvingFeed, setResolvingFeed] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState<Record<string, boolean>>({});
  const [subscribed, setSubscribed] = useState<Record<string, boolean>>({});
  const [categories, setCategories] = useState<PodcastCategory[]>([]);
  const [categoryAttempt, setCategoryAttempt] = useState(0);
  const categoryFailureId = useId();
  const [categoryFailure, setCategoryFailure] = useState<{
    attempt: number;
    message: string;
  }>();
  const [selectedCategory, setSelectedCategory] =
    useState<PodcastCategory | null>(null);
  const [selectedPodcast, setSelectedPodcast] =
    useState<PodcastSearchItem | null>(null);
  const [networkUnavailable, setNetworkUnavailable] =
    useState(isNetworkUnavailable);
  const networkNoticeShownRef = useRef(false);
  const lastNetworkUnavailable = useRef(networkUnavailable);

  const notifyNetworkUnavailable = useCallback(() => {
    setNetworkUnavailable(true);
    if (networkNoticeShownRef.current) return;
    networkNoticeShownRef.current = true;
    onNotify?.(t("podcast:discovery.networkRequired"), "info");
  }, [onNotify, t]);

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
    setSelectedPodcast(null);
  }, [query, selectedCategory?.slug]);

  useEffect(() => {
    if (!ensureNetworkAvailable()) return;
    let active = true;
    const runtimeCurrent = authService.captureRuntimeGuard();
    void api
      .getCategories()
      .then((data) => {
        if (!active || !runtimeCurrent()) return;
        setCategories(Array.isArray(data) ? data : []);
        setCategoryFailure(undefined);
      })
      .catch((error) => {
        if (!active || !runtimeCurrent()) return;
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:discovery.categoriesUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:discovery.categoriesUnavailableMessage",
            ),
          },
          { operation: "podcast.discovery.categories.load" },
        );
        setCategoryFailure({
          attempt: categoryAttempt,
          message: feedback.message,
        });
      });
    return () => {
      active = false;
    };
  }, [api, categoryAttempt, ensureNetworkAvailable, networkUnavailable]);

  const loadDiscovery = useCallback(
    async (request: DiscoveryRequest) => {
      const sequence = ++requestSequence.current;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const isCurrent = () =>
        sequence === requestSequence.current && runtimeCurrent();
      const online = ensureNetworkAvailable();
      setDiscovery((previous) => ({
        request,
        items:
          previous?.request.query === request.query &&
          previous?.request.category?.slug === request.category?.slug
            ? previous?.items
            : undefined,
        pending: online,
        error: online ? undefined : t("podcast:discovery.unavailableMessage"),
      }));
      if (!online) return;

      try {
        const options = { category: request.category?.slug };
        const data = request.query
          ? await api.searchPodcasts(request.query, options)
          : await api.getTrendingPodcasts(options);
        if (isCurrent())
          setDiscovery({
            request,
            items: Array.isArray(data) ? data : [],
            pending: false,
          });
      } catch (error) {
        if (!isCurrent()) return;
        if (isNetworkUnavailable()) notifyNetworkUnavailable();
        const message = getDiscoveryErrorMessage(
          error,
          request.query
            ? "podcast.discovery.search"
            : "podcast.discovery.trending.load",
        );
        setDiscovery((previous) =>
          previous?.request === request
            ? { ...previous, pending: false, error: message }
            : previous,
        );
      }
    },
    [api, ensureNetworkAvailable, notifyNetworkUnavailable, t],
  );

  useEffect(() => {
    const queryPropChanged = lastQueryProp.current !== initialQuery;
    lastQueryProp.current = initialQuery;
    const networkChanged =
      lastNetworkUnavailable.current !== networkUnavailable;
    lastNetworkUnavailable.current = networkUnavailable;
    const input = classifyPodcastSearchInput(
      queryPropChanged
        ? initialQuery
        : networkChanged
          ? (discovery?.request.query ?? initialQuery)
          : query,
    );
    if (input.kind !== "query" && input.kind !== "empty") return;
    const requestedQuery = input.kind === "query" ? input.query : undefined;
    // An explicit submit already started the read before writing the URL.
    if (
      queryPropChanged &&
      discovery &&
      discovery.request.query === requestedQuery &&
      discovery.request.category?.slug === selectedCategory?.slug
    )
      return;
    void loadDiscovery({ query: requestedQuery, category: selectedCategory });
    // Draft edits don't start reads; mount, navigation, and category changes do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, selectedCategory, networkUnavailable]);

  async function handleSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = classifyPodcastSearchInput(query);
    setFeedError(null);

    if (input.kind === "invalid-feed-url") {
      const message = t("podcast:discovery.invalidFeedMessage");
      setFeedError(message);
      onNotify?.(message, "error");
      return;
    }

    if (input.kind === "feed-url") {
      if (!ensureNetworkAvailable()) return;
      if (!onFeedUrlSubmit) {
        const message = t("podcast:discovery.feedUnsupported");
        setFeedError(message);
        onNotify?.(message, "error");
        return;
      }

      try {
        setResolvingFeed(true);
        await onFeedUrlSubmit(input.rssUrl);
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:discovery.feedUnavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:discovery.feedUnavailableMessage",
            ),
          },
          { operation: "podcast.discovery.feed.resolve" },
        );
        setFeedError(feedback.message);
        onNotify?.(feedback.message, "error");
      } finally {
        setResolvingFeed(false);
      }
      return;
    }

    const submittedQuery = input.kind === "query" ? input.query : undefined;
    const read = loadDiscovery({
      query: submittedQuery,
      category: selectedCategory,
    });
    onQuerySubmit?.(submittedQuery ?? "");
    await read;
  }

  async function handleSubscribe(
    e: MouseEvent<HTMLButtonElement>,
    podcast: PodcastSearchItem,
  ) {
    e.stopPropagation();
    const rssUrl = podcast.rss_url.trim();
    if (!rssUrl || subscribing[rssUrl]) return;
    if (!ensureNetworkAvailable()) return;

    const isCurrent = authService.captureRuntimeGuard();
    try {
      setSubscribing((prev) => ({ ...prev, [rssUrl]: true }));
      await api.subscribeToPodcast(rssUrl, { title: podcast.title });
      if (!isCurrent()) return;
      setSubscribed((prev) => ({ ...prev, [rssUrl]: true }));
      onSubscribed?.();
      if (showSubscribeSuccessNotice) {
        onNotify(
          t("podcast:actions.subscribedTo", { title: podcast.title }),
          "success",
        );
      }
    } catch (error) {
      if (!isCurrent()) return;
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage(
            "podcast:subscription.notAddedTitle",
          ),
          messageDescriptor: describeMessage(
            "podcast:subscription.subscribeFailed",
          ),
        },
        { operation: "podcast.discovery.subscribe" },
      );
      onNotify?.(feedback.message, "error");
    } finally {
      setSubscribing((prev) => ({ ...prev, [rssUrl]: false }));
    }
  }

  async function handlePreview(podcast: PodcastSearchItem) {
    setSelectedPodcast(podcast);
    if (!onPreview) return;
    if (!podcast.rss_url) {
      onNotify?.(t("podcast:discovery.previewMissingFeed"), "error");
      return;
    }
    if (!ensureNetworkAvailable()) return;

    try {
      await onPreview(podcast);
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage(
            "podcast:discovery.previewUnavailableTitle",
          ),
          messageDescriptor: describeMessage(
            "podcast:discovery.previewUnavailableMessage",
          ),
        },
        { operation: "podcast.discovery.preview" },
      );
      onNotify?.(feedback.message, "error");
    }
  }

  const activeInput = classifyPodcastSearchInput(query);
  const feedInput =
    activeInput.kind === "feed-url" || activeInput.kind === "invalid-feed-url";
  // Results and Retry describe the accepted input, not unsent text edits.
  const displayedDiscovery = feedInput ? undefined : discovery;
  const displayedRequest = displayedDiscovery?.request;
  const displayList = displayedDiscovery?.items ?? [];
  const isTrending = !displayedRequest?.query;
  const busy =
    !networkUnavailable && (displayedDiscovery?.pending || resolvingFeed);
  const showLoading = useDelayedLoading(busy);
  const submitBusy =
    resolvingFeed || Boolean(displayedDiscovery?.pending && !isTrending);
  const displayError = feedInput ? feedError : displayedDiscovery?.error;
  const offlineBrowse =
    networkUnavailable &&
    !compact &&
    api === defaultPodcastDiscoveryApi &&
    isDesktopRuntime();
  const categorySlug = selectedCategory?.slug ?? null;
  const trendingSnapshot = useMemo(
    () => podcastTrendingSnapshot(categorySlug),
    [categorySlug],
  );
  const savedCategories = usePodcastDiscoverySnapshot(
    podcastCategorySnapshot,
    offlineBrowse,
  );
  const savedTrending = usePodcastDiscoverySnapshot(
    trendingSnapshot,
    offlineBrowse && !feedInput && !displayedRequest?.query,
  );
  const shownCategories = offlineBrowse ? (savedCategories ?? []) : categories;
  const offlineShows = savedTrending?.length
    ? savedTrending.map(({ title, author }) => ({ title, publisher: author }))
    : offlineStarterShows;

  useDetailedActivitySource({
    ownerId: "web:podcast-search",
    domain: "podcast",
    activity: "searching",
    title: t("podcast:discovery.activityTitle"),
    data: {
      view: "search",
      query: displayedRequest?.query,
      mode: feedInput ? "rss" : isTrending ? "trending" : "search",
      category: displayedRequest?.category
        ? {
            id: displayedRequest.category.slug,
            title: displayedRequest.category.name,
          }
        : undefined,
      loading: busy,
      resultCount: displayList.length,
      visibleResults: displayList.slice(0, 12).map((podcast, index) => ({
        id: `result-${index}`,
        title: podcast.title,
        author: podcast.author,
        episodeCount: podcast.episode_count,
        subscribed: Boolean(
          podcast.is_subscribed ||
          (podcast.rss_url && subscribed[podcast.rss_url]),
        ),
      })),
      selectedResult: selectedPodcast
        ? {
            title: selectedPodcast.title,
            author: selectedPodcast.author,
            episodeCount: selectedPodcast.episode_count,
          }
        : undefined,
      subscribingCount: Object.values(subscribing).filter(Boolean).length,
    },
  });

  return (
    <div className={compact ? "space-y-4" : "space-y-8"}>
      <form
        onSubmit={handleSearch}
        className="navigation-content-entrance flex gap-3 relative z-10"
      >
        <div className="relative flex-1 group">
          {!compact ? (
            <div className="absolute inset-0 bg-action-primary-bg/20 blur-xl opacity-0 group-hover:opacity-30 transition-opacity duration-500 rounded-2xl pointer-events-none" />
          ) : null}
          <Search className="absolute start-4 top-1/2 -translate-y-1/2 w-5 h-5 text-text-muted group-focus-within:text-action-primary-bg transition-colors" />
          <input
            ref={searchField}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setFeedError(null);
            }}
            aria-label={t(
              compact && !onFeedUrlSubmit
                ? "navigation:dashboard.setup.searchPodcasts"
                : "podcast:discovery.searchA11y",
            )}
            placeholder={t(
              compact && !onFeedUrlSubmit
                ? "navigation:dashboard.setup.searchPodcasts"
                : "podcast:discovery.searchPlaceholder",
            )}
            className={
              compact
                ? "w-full ps-12 pe-4 py-3 bg-surface-raised border border-border rounded-xl text-text-primary placeholder:text-text-muted"
                : "w-full ps-12 pe-4 py-3.5 bg-surface-card hover:bg-surface-raisedHover backdrop-blur-md border border-border rounded-2xl focus:border-action-primary-bg/50 focus:outline-none focus:ring-1 focus:ring-action-primary-bg/50 text-text-primary placeholder:text-text-muted transition-all font-serif text-lg shadow-inner shadow-border/40"
            }
          />
        </div>
        <button
          type="submit"
          aria-label={t("podcast:discovery.submitA11y")}
          aria-busy={submitBusy || undefined}
          disabled={submitBusy || networkUnavailable}
          className={
            compact
              ? "px-4 py-3 flex items-center justify-center bg-action-primary-bg text-text-inverse rounded-xl disabled:opacity-50"
              : "w-14 h-auto flex items-center justify-center bg-action-primary-bg text-text-inverse rounded-2xl hover:bg-action-primary-bg/90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          }
        >
          {submitBusy ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <Search className="w-5 h-5" />
          )}
        </button>
      </form>

      {!networkUnavailable && categoryFailure ? (
        <div
          className="flex flex-wrap items-center gap-2 text-sm text-text-secondary"
          aria-busy={categoryAttempt !== categoryFailure.attempt || undefined}
        >
          <p id={categoryFailureId} role="status">
            {categoryFailure.message}
          </p>
          <RetryIconButton
            label={t("common:actions.retry")}
            describedBy={categoryFailureId}
            onClick={() => setCategoryAttempt(categoryAttempt + 1)}
            disabled={categoryAttempt !== categoryFailure.attempt}
          />
        </div>
      ) : null}

      {shownCategories.length > 0 ? (
        <div className="navigation-content-entrance flex gap-2 overflow-x-auto pb-2 -mx-2 px-2 md:mx-0 md:px-0 md:flex-wrap custom-scrollbar">
          <button
            onClick={() => setSelectedCategory(null)}
            className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all border ${
              !selectedCategory
                ? "bg-action-primary-bg text-text-inverse border-action-primary-bg"
                : "bg-surface-card border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover"
            }`}
          >
            {t("podcast:discovery.allCategories")}
          </button>
          {shownCategories.map((cat) => (
            <button
              key={cat.slug}
              onClick={() => setSelectedCategory(cat)}
              className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all border ${
                selectedCategory?.slug === cat.slug
                  ? "bg-action-primary-bg text-text-inverse border-action-primary-bg"
                  : "bg-surface-card border-border text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover"
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      ) : null}

      <div
        className={`space-y-4 ${busy && displayList.length === 0 ? "" : "navigation-content-entrance"}`}
        aria-busy={(busy && displayList.length > 0) || undefined}
      >
        {!networkUnavailable && !busy && displayError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-center gap-3 rounded-2xl border border-dashed border-action-destructive-bg/50 p-4"
          >
            <p id={discoveryFailureId} className="text-sm text-text-secondary">
              {displayError}
            </p>
            {displayedRequest ? (
              <RetryIconButton
                label={t("common:actions.retry")}
                describedBy={discoveryFailureId}
                onClick={() => {
                  searchField.current?.focus();
                  void loadDiscovery(displayedRequest);
                }}
              />
            ) : null}
          </div>
        ) : null}
        {busy && displayList.length === 0 ? (
          <div
            role={showLoading ? "status" : undefined}
            aria-live="polite"
            className="py-12 text-center flex flex-col items-center gap-3"
          >
            {showLoading ? (
              <>
                <Loader2
                  aria-hidden="true"
                  className="w-8 h-8 animate-spin text-action-primary-bg"
                />
                <span className="text-xs font-mono uppercase tracking-widest text-text-muted">
                  {t(
                    resolvingFeed
                      ? "podcast:discovery.opening"
                      : "podcast:discovery.searching",
                  )}
                </span>
              </>
            ) : null}
          </div>
        ) : networkUnavailable ? (
          <div className="text-center py-12 border border-dashed border-border rounded-2xl">
            <p className="text-text-muted text-sm">
              {t("podcast:discovery.networkLibraryAvailable")}
            </p>
            {!compact && isDesktopRuntime() ? (
              <ul className="mx-auto mt-5 grid max-w-4xl gap-3 px-4 text-start sm:grid-cols-3">
                {offlineShows.map(({ title, publisher }) => (
                  <li
                    key={title}
                    className="flex items-start gap-3 rounded-xl border border-border bg-surface-card p-4"
                  >
                    <Headphones
                      aria-hidden="true"
                      className="mt-0.5 h-5 w-5 shrink-0 text-text-muted"
                    />
                    <div>
                      <p className="font-semibold text-text-primary">{title}</p>
                      <p className="text-sm text-text-muted">{publisher}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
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
                ? displayedRequest?.category
                  ? t("podcast:discovery.trendingIn", {
                      category: displayedRequest.category.name,
                    })
                  : t("podcast:discovery.trending")
                : displayedRequest?.category
                  ? t("podcast:discovery.searchResultsIn", {
                      category: displayedRequest.category.name,
                    })
                  : t("podcast:discovery.searchResults")}
            </h2>
            <div
              className={
                compact
                  ? "space-y-2"
                  : "grid grid-cols-2 gap-4 sm:gap-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6"
              }
            >
              {displayList.map((podcast) => {
                const artworkImageUrl = resolveListCoverImageUrl(podcast);
                const episodeCount = podcast.episode_count ?? 0;
                const isSubscribed =
                  subscribed[podcast.rss_url] || podcast.is_subscribed;
                const isSubscribing = subscribing[podcast.rss_url];
                const subscribeButton = podcast.rss_url ? (
                  <button
                    type="button"
                    aria-label={t(
                      isSubscribed
                        ? "podcast:actions.subscribedTo"
                        : "podcast:actions.subscribeTo",
                      { title: podcast.title },
                    )}
                    aria-busy={isSubscribing || undefined}
                    onClick={(event) => void handleSubscribe(event, podcast)}
                    disabled={isSubscribing || isSubscribed}
                    className={
                      compact
                        ? "flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border text-text-primary enabled:hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:text-text-muted"
                        : libraryCoverQuickActionClass
                    }
                  >
                    {isSubscribing ? (
                      <Loader2
                        aria-hidden="true"
                        className="h-4 w-4 animate-spin"
                      />
                    ) : isSubscribed ? (
                      <Check
                        aria-hidden="true"
                        className={`h-4 w-4${compact ? "" : " text-status-success-fg"}`}
                      />
                    ) : (
                      <Plus aria-hidden="true" className="h-4 w-4" />
                    )}
                  </button>
                ) : null;
                if (compact)
                  return (
                    <div
                      key={podcast.rss_url}
                      onClick={
                        onPreview
                          ? () => void handlePreview(podcast)
                          : undefined
                      }
                      className={`flex min-w-0 items-center gap-3 rounded-xl border border-border-subtle bg-surface-card p-2.5 pe-3 ${onPreview ? "cursor-pointer hover:bg-surface-raised" : ""}`}
                    >
                      <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-raised">
                        <Headphones
                          aria-hidden="true"
                          className="h-5 w-5 text-text-muted"
                        />
                        {artworkImageUrl ? (
                          <PodcastArtworkImage
                            src={artworkImageUrl}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        ) : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3
                          className="truncate text-sm font-semibold text-text-primary"
                          title={podcast.title}
                        >
                          {podcast.title}
                        </h3>
                        <p className="truncate text-xs text-text-secondary">
                          {podcast.author || t("podcast:labels.unknownAuthor")}
                        </p>
                      </div>
                      {subscribeButton}
                    </div>
                  );
                return (
                  <div
                    key={podcast.rss_url}
                    onClick={() => void handlePreview(podcast)}
                    className={`group block overflow-hidden rounded-2xl border border-border bg-surface-card/95 backdrop-blur-md transition-all duration-300 ${
                      onPreview
                        ? "cursor-pointer hover:-translate-y-1 hover:border-action-primary-bg/50 hover:shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.15)]"
                        : ""
                    }`}
                  >
                    <div className="cover-reveal-boundary relative aspect-square overflow-hidden">
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-surface-raised to-surface-card"
                      >
                        <Headphones className="h-12 w-12 text-text-muted" />
                      </div>
                      {artworkImageUrl ? (
                        <PodcastArtworkImage
                          src={artworkImageUrl}
                          alt={podcast.title}
                          referrerPolicy="no-referrer"
                          className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-110"
                        />
                      ) : null}
                      <CoverRevealPlaceholder />
                      <div className="absolute inset-0 bg-gradient-to-t from-surface-canvas via-transparent to-transparent opacity-60" />
                      {subscribeButton}
                    </div>

                    <div className="p-5">
                      <h3
                        className="mb-1.5 line-clamp-1 font-serif text-base font-bold text-text-primary transition-colors group-hover:text-action-primary-bg"
                        title={podcast.title}
                      >
                        {podcast.title}
                      </h3>
                      <p className="mb-3 truncate font-mono text-xs text-text-muted">
                        {podcast.author || t("podcast:labels.unknownAuthor")}
                      </p>
                      {episodeCount > 0 || podcast.explicit === true ? (
                        <div className="flex flex-wrap gap-2">
                          {episodeCount > 0 ? (
                            <span className="rounded border border-border bg-surface-card px-2 py-1 font-mono text-[10px] text-text-muted">
                              {t("podcast:counts.episodeShort", {
                                formattedCount:
                                  formatter.formatNumber(episodeCount),
                              })}
                            </span>
                          ) : null}
                          {podcast.explicit === true ? (
                            <span className="rounded border border-border bg-surface-raised px-2 py-1 font-mono text-[10px] text-text-secondary">
                              {t("podcast:labels.explicit")}
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : !displayError &&
          (feedInput || displayedDiscovery?.items !== undefined) ? (
          <div className="text-center py-12 border border-dashed border-border rounded-2xl">
            <p className="text-text-muted text-sm">
              {activeInput.kind === "feed-url"
                ? t("podcast:discovery.openFeedPrompt")
                : activeInput.kind === "invalid-feed-url"
                  ? t("podcast:discovery.invalidFeedMessage")
                  : displayedRequest?.query
                    ? t("podcast:discovery.noResultsForPlain", {
                        query: displayedRequest.query,
                      })
                    : t("podcast:discovery.noChannels")}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
