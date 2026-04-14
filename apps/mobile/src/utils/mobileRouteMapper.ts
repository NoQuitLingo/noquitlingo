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

export const mapBackendRouteToMobile = (path: string, query?: RouteQuery) => {
  const normalizedPath = (path || "").trim();
  if (!normalizedPath) return "/(tabs)/nav";

  const { pathname, params } = normalizeInput(normalizedPath, query);

  if (pathname === "/nav") {
    return withQuery("/(tabs)/nav", params);
  }

  if (pathname === "/sources") {
    const tab = params.get("tab");
    const next = new URLSearchParams(params);
    next.delete("tab");
    if (tab === "library") {
      return withQuery("/(tabs)/library", next);
    }
    return withQuery("/(tabs)/discover", next);
  }

  if (pathname === "/settings") {
    return withQuery("/(tabs)/settings", params);
  }

  if (pathname === "/review-queue") {
    return withQuery("/(tabs)", params);
  }

  if (pathname === "/performance") {
    return withQuery("/(tabs)/stats", params);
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

  if (pathname.startsWith("/podcast/feed/")) {
    const feedId = pathname.split("/").pop();
    const resumeEpisode = params.get("resume_episode");
    if (resumeEpisode) {
      return `/podcast/player?episodeId=${encodeURIComponent(resumeEpisode)}`;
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
