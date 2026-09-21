type RouteQueryValue = string | number | boolean | null | undefined;

const toPathSegment = (value: string | number) =>
  encodeURIComponent(String(value));

const withQuery = (
  pathname: string,
  query?: Record<string, RouteQueryValue>,
) => {
  if (!query) {
    return pathname;
  }

  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => {
    if (value === null || value === undefined) {
      return;
    }
    params.set(key, String(value));
  });

  const text = params.toString();
  return text ? `${pathname}?${text}` : pathname;
};

export const tabNavigatorRoutes = Object.freeze({
  home: "/(tabs)/nav",
  sources: "/(tabs)/sources",
  podcast: "/(tabs)/podcast",
  review: "/(tabs)",
  settings: "/(tabs)/settings",
  stats: "/(tabs)/stats",
});

export const mobileRoutes = Object.freeze({
  home: () => "/",
  authLogin: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/auth/login", query),
  authAddAccount: () => "/auth/add-account",
  authRegister: () => "/auth/register",
  nav: () => "/nav",
  reviewQueue: () => "/review-queue",
  podcastClipReview: (queue: "due" | "new") =>
    withQuery("/review/podcast-clips", { queue }),
  sources: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/sources", query),
  readingIndex: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/reading", query),
  sentenceStudy: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/sentence-study", query),
  dictionary: () => "/dictionary",
  weakPoints: () => "/weak-points",
  studyDetail: (sourceId: string) => `/study/${toPathSegment(sourceId)}`,
  voice: () => "/voice",
  voiceLab: () => "/voice-lab",
  performance: () => "/performance",
  performanceAnalyticsDebug: () => "/performance/analytics-debug",
  designSystem: () => "/debug/design-system",
  tabHome: () => tabNavigatorRoutes.home,
  tabSources: (query?: Record<string, RouteQueryValue>) =>
    withQuery(tabNavigatorRoutes.sources, query),
  tabReview: (query?: Record<string, RouteQueryValue>) =>
    withQuery(tabNavigatorRoutes.review, query),
  tabSettings: () => tabNavigatorRoutes.settings,
  tabStats: (query?: Record<string, RouteQueryValue>) =>
    withQuery(tabNavigatorRoutes.stats, query),
  podcastRoot: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/podcast", query),
  podcastFromNavSource: () =>
    withQuery("/podcast", {
      from: "nav",
      collection: "podcast",
    }),
  podcastFeed: (
    feedId: string | number,
    query?: Record<string, RouteQueryValue>,
  ) => withQuery(`/podcast/${toPathSegment(feedId)}`, query),
  podcastPreview: (rssUrl?: string) =>
    withQuery("/podcast/preview", rssUrl ? { rss_url: rssUrl } : undefined),
  podcastPlaylists: () => "/podcast/playlists",
  podcastPlaylist: (playlistId: string) =>
    `/podcast/playlist/${toPathSegment(playlistId)}`,
  podcastFavoritesTab: () => withQuery("/podcast", { tab: "favorites" }),
  podcastDownloadsTab: () => withQuery("/podcast", { tab: "downloads" }),
  podcastPlaylistsTab: () => withQuery("/podcast", { tab: "playlists" }),
  podcastLibraryTab: () => withQuery("/podcast", { tab: "library" }),
  podcastSearchTab: () => withQuery("/podcast", { tab: "search" }),
  podcastPlayer: (episodeId: string | number, returnTo?: string) => ({
    pathname: "/podcast/player",
    params: {
      episodeId: String(episodeId),
      ...(returnTo ? { returnTo } : {}),
    },
  }),
  audiobookLibrary: () => "/audiobook",
  audiobookDetail: (bookId: string) => `/audiobook/${toPathSegment(bookId)}`,
  audiobookNowPlaying: (bookId: string) =>
    `/audiobook/listen/${toPathSegment(bookId)}`,
  audiobookPlayer: (bookId: string) =>
    `/player/audiobook/${toPathSegment(bookId)}`,
  visualReadingLibrary: () => "/comic",
  comicReader: (itemId: string) => `/comic/${toPathSegment(itemId)}`,
  pdfReader: (itemId: string) => `/pdf/${toPathSegment(itemId)}`,
  visualPdfReader: (itemId: string) => `/pdf-visual/${toPathSegment(itemId)}`,
  unifiedPlayer: (
    sourceType: "podcast" | "audiobook",
    contentId: string | number,
  ) => `/player/${toPathSegment(sourceType)}/${toPathSegment(contentId)}`,
});

export const getPodcastPlayerCollapseFallback = (
  returnTo?: string | string[],
) => {
  const value = Array.isArray(returnTo) ? returnTo[0] : returnTo;
  if (!value || !value.startsWith("/") || value.includes("/podcast/player")) {
    return mobileRoutes.podcastRoot();
  }
  return value;
};

const tabNavigatorPublicPaths = new Set<string>([
  "/",
  "/nav",
  "/sources",
  "/stats",
  "/settings",
]);

export const isTabNavigatorPath = (
  pathname: string,
  segments: readonly string[] = [],
) =>
  segments[0] === "(tabs)" ||
  tabNavigatorPublicPaths.has(pathname) ||
  pathname.startsWith("/(tabs)");

export const shouldHideGlobalPlayerBar = (pathname: string) =>
  pathname.includes("/podcast/player") ||
  pathname.startsWith("/audiobook/listen/") ||
  pathname.startsWith("/player/") ||
  pathname.startsWith("/comic") ||
  pathname.startsWith("/pdf") ||
  pathname.startsWith("/debug/design-system") ||
  pathname.startsWith("/auth/");
