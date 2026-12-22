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
  library: "/(tabs)/library",
  review: "/(tabs)",
  settings: "/settings/home",
  stats: "/(tabs)/stats",
});

export const mobileRoutes = Object.freeze({
  home: () => "/",
  authLogin: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/auth/login", query),
  authAddAccount: () => "/auth/add-account",
  authAddAccountRegister: () => "/auth/add-account/register",
  authReauthenticate: (returnTo: string = tabNavigatorRoutes.home) =>
    withQuery("/auth/login", { mode: "reauthenticate", returnTo }),
  authRegister: () => "/auth/register",
  nav: () => "/nav",
  welcome: () => "/welcome" as const,
  podcastEpisodeReview: (
    episode: number,
    query?: Record<string, RouteQueryValue>,
  ) => withQuery("/review/podcast-clips", { ...query, episode }),
  readingChapter: (sourceId: string, query?: Record<string, RouteQueryValue>) =>
    withQuery(`/reading/${toPathSegment(sourceId)}`, query),
  readingIndex: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/reading", query),
  sentenceStudy: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/sentence-study", query),
  dictionary: () => "/dictionary",
  studyDetail: (sourceId: string) => `/study/${toPathSegment(sourceId)}`,
  voice: () => "/voice",
  voiceLab: () => "/voice-lab",
  assistantLab: () => "/assistant-lab" as const,
  performance: () => "/performance",
  performanceAnalyticsDebug: () => "/performance/analytics-debug",
  designSystem: () => "/debug/design-system",
  tabHome: () => tabNavigatorRoutes.home,
  tabLibrary: (query?: Record<string, RouteQueryValue>) =>
    withQuery(tabNavigatorRoutes.library, query),
  tabReview: (query?: Record<string, RouteQueryValue>) =>
    withQuery(tabNavigatorRoutes.review, query),
  tabSettings: () => tabNavigatorRoutes.settings,
  settingsAiConsent: () => "/settings/ai-consent",
  settingsChangePassword: () => "/settings/change-password" as const,
  settingsExtensions: () => "/settings/extensions" as const,
  settingsAbout: () => "/settings/about",
  settingsWhatsNew: () => "/settings/whats-new",
  settingsOpenSourceLicenses: () => "/settings/open-source-licenses",
  tabStats: (query?: Record<string, RouteQueryValue>) =>
    withQuery(tabNavigatorRoutes.stats, query),
  podcastRoot: (query?: Record<string, RouteQueryValue>) =>
    withQuery("/podcast", query),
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
  audiobookLibrary: () =>
    withQuery(tabNavigatorRoutes.library, { category: "audiobooks" }),
  audiobookDetail: (bookId: string) => `/audiobook/${toPathSegment(bookId)}`,
  audiobookNowPlaying: (bookId: string, returnTo?: string) =>
    withQuery(`/audiobook/listen/${toPathSegment(bookId)}`, { returnTo }),
  audiobookPlayer: (bookId: string) =>
    `/player/audiobook/${toPathSegment(bookId)}`,
  visualReadingLibrary: () =>
    withQuery(tabNavigatorRoutes.library, { category: "comics" }),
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

export const getAudiobookPlayerCollapseFallback = (
  returnTo?: string | string[],
) => {
  const value = Array.isArray(returnTo) ? returnTo[0] : returnTo;
  if (
    !value?.startsWith("/") ||
    value.startsWith("//") ||
    value.startsWith("/audiobook/listen/")
  ) {
    return mobileRoutes.audiobookLibrary();
  }
  return value;
};

const tabNavigatorPublicPaths = new Set<string>([
  "/",
  "/nav",
  "/library",
  "/podcast",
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

export const shouldHideGlobalPlayerBar = (
  pathname: string,
  reviewWorkspace?: string | string[],
) =>
  pathname === mobileRoutes.welcome() ||
  (pathname.startsWith("/reading/") && reviewWorkspace === "1") ||
  pathname === "/review/podcast-clips" ||
  pathname.includes("/podcast/player") ||
  pathname.startsWith("/audiobook/listen/") ||
  pathname.startsWith("/player/") ||
  pathname.startsWith("/comic") ||
  pathname.startsWith("/pdf") ||
  pathname.startsWith("/study/") ||
  pathname.startsWith("/debug/design-system") ||
  pathname.startsWith("/auth/");
