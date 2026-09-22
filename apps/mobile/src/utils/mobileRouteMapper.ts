import { mobileRoutes, tabNavigatorRoutes } from "../navigation/routes";

type RouteQueryValue = string | number | boolean | null | undefined;

export type RouteQuery = Record<string, RouteQueryValue>;

const toStringValue = (value: RouteQueryValue) => {
  if (value === null || value === undefined) return null;
  return String(value);
};

const normalizeInput = (path: string, query?: RouteQuery) => {
  const [pathname, rawSearch = ""] = path.split("?");
  const params = new URLSearchParams(rawSearch);

  if (query) {
    Object.entries(query).forEach(([key, value]) => {
      const text = toStringValue(value);
      if (text === null) return;
      params.set(key, text);
    });
  }

  return {
    pathname: pathname || "/",
    params,
  };
};

const withQuery = (pathname: string, query: URLSearchParams) => {
  const text = query.toString();
  return text ? `${pathname}?${text}` : pathname;
};

const encodePathSegment = (value: string) => {
  try {
    return encodeURIComponent(decodeURIComponent(value));
  } catch {
    return encodeURIComponent(value);
  }
};

const withLibraryCategory = (
  category: "audiobooks" | "comics",
  query: URLSearchParams,
) => {
  const next = new URLSearchParams(query);
  next.set("category", category);
  return withQuery(tabNavigatorRoutes.library, next);
};

export const mapBackendRouteToMobile = (path: string, query?: RouteQuery) => {
  const normalizedPath = (path || "").trim();
  if (!normalizedPath) return mobileRoutes.tabHome();

  const { pathname, params } = normalizeInput(normalizedPath, query);

  if (pathname === "/nav") {
    return withQuery(tabNavigatorRoutes.home, params);
  }

  if (pathname === "/library") {
    return tabNavigatorRoutes.library;
  }

  if (pathname === "/settings") {
    return withQuery(tabNavigatorRoutes.settings, params);
  }

  if (pathname === "/review-queue") {
    return withQuery("/review-queue", params);
  }

  if (pathname === "/review/sentences") {
    return withQuery("/review-queue", params);
  }

  if (pathname === "/performance") {
    return withQuery(tabNavigatorRoutes.stats, params);
  }

  if (pathname === "/reading") {
    const sourceId = params.get("source_id");
    const bookId = params.get("book_id");
    if (sourceId) {
      return `/reading/${encodeURIComponent(sourceId)}`;
    }
    if (bookId) {
      return `/reading?book_id=${encodeURIComponent(bookId)}`;
    }
    return "/reading";
  }

  if (pathname === "/sentence-study") {
    const sourceId = params.get("source_id");
    const bookId = params.get("book_id");
    if (sourceId) {
      return `/study/${encodeURIComponent(sourceId)}`;
    }
    if (bookId) {
      return `/sentence-study?book_id=${encodeURIComponent(bookId)}`;
    }
    return "/sentence-study";
  }

  if (pathname === "/comic") {
    return withLibraryCategory("comics", params);
  }

  if (pathname === "/pdf") {
    return withQuery(mobileRoutes.tabLibrary(), params);
  }

  if (pathname.startsWith("/comic/")) {
    const itemId = pathname.split("/").pop();
    if (itemId) {
      return withQuery(`/comic/${encodePathSegment(itemId)}`, params);
    }
    return withLibraryCategory("comics", params);
  }

  if (pathname.startsWith("/pdf/")) {
    const itemId = pathname.split("/").pop();
    if (itemId) {
      return withQuery(`/pdf/${encodePathSegment(itemId)}`, params);
    }
    return withQuery(mobileRoutes.tabLibrary(), params);
  }

  if (pathname.startsWith("/mobile-pdf/")) {
    const itemId = pathname.split("/").pop();
    if (itemId) {
      return withQuery(`/pdf/${encodePathSegment(itemId)}`, params);
    }
    return withQuery(mobileRoutes.tabLibrary(), params);
  }

  if (pathname.startsWith("/podcast/feed/")) {
    const feedId = pathname.split("/").pop();
    const resumeEpisode = params.get("resume_episode");
    if (resumeEpisode) {
      const next = new URLSearchParams();
      next.set("episodeId", resumeEpisode);
      next.set("resume", "1");
      const sourceType = params.get("source_type");
      const sourceId = params.get("source_id");
      const sourceName = params.get("source_name");
      if (sourceType) next.set("sourceType", sourceType);
      if (sourceId) next.set("sourceId", sourceId);
      if (sourceName) next.set("sourceName", sourceName);
      return `/podcast/player?${next.toString()}`;
    }
    if (feedId) {
      return `/podcast/${encodeURIComponent(feedId)}`;
    }
    return "/podcast";
  }

  if (pathname === "/podcast/search") {
    const next = new URLSearchParams(params);
    next.set("tab", "search");
    return withQuery("/podcast", next);
  }

  if (pathname === "/podcast/downloads") {
    const next = new URLSearchParams(params);
    next.set("tab", "downloads");
    return withQuery("/podcast", next);
  }

  if (pathname === "/podcast/favorites") {
    const next = new URLSearchParams(params);
    next.set("tab", "favorites");
    return withQuery("/podcast", next);
  }

  if (pathname === "/podcast/playlists") {
    const next = new URLSearchParams(params);
    next.set("tab", "playlists");
    return withQuery("/podcast", next);
  }

  if (pathname.startsWith("/podcast/playlist/")) {
    const playlistId = pathname.split("/").pop();
    const resumeEpisode = params.get("resume_episode");
    if (resumeEpisode) {
      const next = new URLSearchParams();
      next.set("episodeId", resumeEpisode);
      next.set("resume", "1");
      next.set("sourceType", "playlist");
      if (playlistId) next.set("sourceId", playlistId);
      const sourceName = params.get("source_name");
      if (sourceName) next.set("sourceName", sourceName);
      return `/podcast/player?${next.toString()}`;
    }
    if (playlistId) {
      return withQuery(
        `/podcast/playlist/${encodePathSegment(playlistId)}`,
        params,
      );
    }
    return withQuery("/podcast", params);
  }

  if (pathname === "/podcast/opml") {
    return withQuery("/podcast", params);
  }

  if (pathname === "/podcast/preview") {
    return withQuery("/podcast/preview", params);
  }

  if (pathname.startsWith("/player/podcast/")) {
    const episodeId = pathname.split("/").pop();
    if (episodeId) {
      return `/player/podcast/${encodeURIComponent(episodeId)}`;
    }
    return "/podcast";
  }

  if (pathname === "/audiobook") {
    return withLibraryCategory("audiobooks", params);
  }

  if (pathname.startsWith("/audiobook/")) {
    const bookId = pathname.split("/").pop();
    if (bookId) {
      const next = new URLSearchParams(params);
      next.delete("mode");
      return withQuery(`/audiobook/${encodeURIComponent(bookId)}`, next);
    }
  }

  if (pathname.startsWith("/player/audiobook/")) {
    const bookId = pathname.split("/").pop();
    if (bookId) {
      const next = new URLSearchParams(params);
      next.delete("mode");
      return withQuery(`/player/audiobook/${encodeURIComponent(bookId)}`, next);
    }
  }

  return withQuery(pathname, params);
};
