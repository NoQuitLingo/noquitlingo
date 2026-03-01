import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { BookOpen, Headphones, Loader2, Radio, Sparkles } from "lucide-react";

import { apiGet } from "../api/auth";
import MainRouteHeader from "../components/MainRouteHeader";

type CollectionId = "reading" | "podcast" | "audiobook";

interface ReadingSource {
  source_id: string;
  name: string;
  source_type?: string;
  status?: string;
}

interface SourceBook {
  book_id: string;
  title: string;
  cover_url?: string | null;
  media_type?: string | null;
}

interface PodcastFeed {
  id: number;
  title: string;
  author?: string;
  episode_count?: number;
  image_url?: string;
}

interface DisplaySource {
  id: string;
  label: string;
  title: string;
  subtitle: string;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
  path: string;
}

interface DisplayBook {
  id: string;
  title: string;
  subtitle: string;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
  path: string;
}

const collectionMeta: Record<
  CollectionId,
  { label: string; icon: typeof BookOpen; helper: string }
> = {
  reading: {
    label: "Reading Sources",
    icon: BookOpen,
    helper: "Switch subscribed reading sources and continue study quickly.",
  },
  podcast: {
    label: "Podcast Sources",
    icon: Radio,
    helper: "Open your podcast channels and start from feed view.",
  },
  audiobook: {
    label: "Audiobook Sources",
    icon: Headphones,
    helper: "Browse audiobook resources from your subscribed sources.",
  },
};

const isCollectionId = (value: string | null): value is CollectionId =>
  value === "reading" || value === "podcast" || value === "audiobook";

const colorTones = [
  "from-accent-primary/20 via-accent-secondary/20 to-semantic-info/20",
  "from-semantic-warning/25 via-accent-primary/12 to-semantic-info/20",
  "from-semantic-success/25 via-accent-primary/10 to-accent-secondary/18",
  "from-semantic-info/24 via-accent-secondary/16 to-accent-primary/15",
  "from-accent-secondary/24 via-accent-primary/14 to-semantic-warning/16",
];

const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

const titleGlyph = (value: unknown) => {
  const trimmed = safeTitle(value, "EN");
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "EN";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || "E"}${parts[1][0] || "N"}`.toUpperCase();
};

const withTone = (index: number) => colorTones[index % colorTones.length];

export default function LibraryView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeCollection, setActiveCollection] =
    useState<CollectionId>("reading");

  const [readingSources, setReadingSources] = useState<ReadingSource[]>([]);
  const [podcastFeeds, setPodcastFeeds] = useState<PodcastFeed[]>([]);
  const [activeReadingSourceId, setActiveReadingSourceId] = useState<
    string | null
  >(null);
  const [activeAudiobookSourceId, setActiveAudiobookSourceId] = useState<
    string | null
  >(null);
  const [readingBooksBySource, setReadingBooksBySource] = useState<
    Record<string, SourceBook[]>
  >({});
  const [readingBooksLoading, setReadingBooksLoading] = useState<
    Record<string, boolean>
  >({});

  useEffect(() => {
    const param = searchParams.get("collection");
    if (isCollectionId(param)) {
      setActiveCollection(param);
      return;
    }
    setActiveCollection("reading");
  }, [searchParams]);

  useEffect(() => {
    if (activeCollection !== "reading") {
      return;
    }
    const sourceParam = searchParams.get("source");
    if (sourceParam) {
      setActiveReadingSourceId(sourceParam);
      return;
    }
    if (readingSources.length > 0) {
      setActiveReadingSourceId(readingSources[0].source_id);
    }
  }, [activeCollection, readingSources, searchParams]);

  useEffect(() => {
    if (activeCollection !== "audiobook") {
      return;
    }
    const sourceParam = searchParams.get("source");
    if (sourceParam) {
      setActiveAudiobookSourceId(sourceParam);
      return;
    }
    if (readingSources.length > 0) {
      setActiveAudiobookSourceId(readingSources[0].source_id);
    }
  }, [activeCollection, readingSources, searchParams]);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const [readingResp, podcastResp] = (await Promise.all([
          apiGet("/api/reading-sources"),
          apiGet("/api/podcast/feeds"),
        ])) as [{ items?: ReadingSource[] }, PodcastFeed[]];

        setReadingSources(
          Array.isArray(readingResp?.items) ? readingResp.items : [],
        );
        setPodcastFeeds(Array.isArray(podcastResp) ? podcastResp : []);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Failed to load library");
      } finally {
        setLoading(false);
      }
    };

    void load();
  }, []);

  useEffect(() => {
    const activeSourceIdForBooks =
      activeCollection === "reading"
        ? activeReadingSourceId
        : activeCollection === "audiobook"
          ? activeAudiobookSourceId
          : null;

    if (!activeSourceIdForBooks) {
      return;
    }
    if (readingBooksBySource[activeSourceIdForBooks]) {
      return;
    }

    let cancelled = false;
    const loadBooks = async () => {
      setReadingBooksLoading((prev) => ({
        ...prev,
        [activeSourceIdForBooks]: true,
      }));
      try {
        const payload = (await apiGet(
          `/api/reading-sources/${encodeURIComponent(activeSourceIdForBooks)}/books`,
        )) as { items?: SourceBook[] };
        if (cancelled) {
          return;
        }
        setReadingBooksBySource((prev) => ({
          ...prev,
          [activeSourceIdForBooks]: Array.isArray(payload.items)
            ? payload.items
            : [],
        }));
      } finally {
        if (!cancelled) {
          setReadingBooksLoading((prev) => ({
            ...prev,
            [activeSourceIdForBooks]: false,
          }));
        }
      }
    };

    void loadBooks();

    return () => {
      cancelled = true;
    };
  }, [
    activeAudiobookSourceId,
    activeCollection,
    activeReadingSourceId,
    readingBooksBySource,
  ]);

  const sourceCount = useMemo(
    () => ({
      reading: readingSources.length,
      podcast: podcastFeeds.length,
      audiobook: readingSources.length,
    }),
    [podcastFeeds.length, readingSources.length],
  );

  const switchCollection = (next: CollectionId) => {
    const nextParams: Record<string, string> = { collection: next };
    if (next === "reading" && activeReadingSourceId) {
      nextParams.source = activeReadingSourceId;
    }
    if (next === "audiobook" && activeAudiobookSourceId) {
      nextParams.source = activeAudiobookSourceId;
    }
    setSearchParams(nextParams);
  };

  const switchReadingSource = (sourceId: string) => {
    setActiveReadingSourceId(sourceId);
    setSearchParams({ collection: "reading", source: sourceId });
  };

  const switchAudiobookSource = (sourceId: string) => {
    setActiveAudiobookSourceId(sourceId);
    setSearchParams({ collection: "audiobook", source: sourceId });
  };

  const activeSources = useMemo<DisplaySource[]>(() => {
    if (activeCollection === "podcast") {
      return podcastFeeds.map((feed, index) => ({
        id: String(feed.id),
        label: "PODCAST",
        title: safeTitle(feed.title),
        subtitle: `${feed.author || "podcast"}${typeof feed.episode_count === "number" ? ` · ${feed.episode_count} episodes` : ""}`,
        coverGlyph: titleGlyph(feed.title),
        coverTone: withTone(index + 1),
        coverImage: feed.image_url,
        path: `/podcast/feed/${feed.id}`,
      }));
    }

    return [];
  }, [activeCollection, podcastFeeds]);

  const activeReadingBooks =
    activeReadingSourceId && readingBooksBySource[activeReadingSourceId]
      ? readingBooksBySource[activeReadingSourceId]
      : [];

  const readingBookCards = useMemo<DisplayBook[]>(() => {
    if (!activeReadingSourceId) {
      return [];
    }
    return activeReadingBooks.map((book, index) => ({
      id: book.book_id,
      title: safeTitle(book.title),
      subtitle: "Ready to open",
      coverGlyph: titleGlyph(book.title),
      coverTone: withTone(index + 1),
      coverImage: book.cover_url || undefined,
      path: `/nav?library=reading&source=${encodeURIComponent(activeReadingSourceId)}&book=${encodeURIComponent(book.book_id)}`,
    }));
  }, [activeReadingBooks, activeReadingSourceId]);

  const activeAudiobookBooks =
    activeAudiobookSourceId && readingBooksBySource[activeAudiobookSourceId]
      ? readingBooksBySource[activeAudiobookSourceId].filter(
          (book) => String(book.media_type || "").toLowerCase() === "audio",
        )
      : [];

  const audiobookBookCards = useMemo<DisplayBook[]>(() => {
    if (!activeAudiobookSourceId) {
      return [];
    }
    return activeAudiobookBooks.map((book, index) => ({
      id: book.book_id,
      title: safeTitle(book.title),
      subtitle: "Audio resource",
      coverGlyph: titleGlyph(book.title),
      coverTone: withTone(index + 1),
      coverImage: book.cover_url || undefined,
      path: `/sources/study?source=${encodeURIComponent(activeAudiobookSourceId)}&book=${encodeURIComponent(book.book_id)}`,
    }));
  }, [activeAudiobookBooks, activeAudiobookSourceId]);

  return (
    <>
      <div className="relative min-h-screen overflow-hidden bg-bg-base font-sans text-text-primary">
        <div className="fixed inset-0 -z-10 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 -z-10 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 -z-10 pointer-events-none opacity-[0.02]"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <MainRouteHeader />

        <main className="relative z-10 mx-auto w-full max-w-6xl px-6 pb-28 pt-8 md:px-12">
          <header className="mb-8 rounded-2xl border border-border bg-bg-surface/95 p-6 shadow-xl backdrop-blur-xl md:p-8">
            <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-base px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
              <Sparkles className="h-3.5 w-3.5" />
              Source Switcher
            </p>
            <h1 className="text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
              Library
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-text-muted">
              Choose a collection, browse available sources, and jump straight
              into the source you want.
            </p>
          </header>

          <section className="mb-6 rounded-2xl border border-border bg-bg-surface/95 p-3 shadow-xl backdrop-blur-xl">
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              {(Object.keys(collectionMeta) as CollectionId[]).map((id) => {
                const item = collectionMeta[id];
                const Icon = item.icon;
                const active = activeCollection === id;

                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => switchCollection(id)}
                    className={`rounded-xl border px-4 py-3 text-left transition-all ${
                      active
                        ? "border-accent-primary/40 bg-bg-elevated"
                        : "border-border-subtle bg-bg-surface hover:border-border"
                    }`}
                  >
                    <div className="mb-2 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-bg-base text-text-primary">
                      <Icon className="h-4 w-4" />
                    </div>
                    <p className="text-sm font-semibold text-text-primary">
                      {item.label}
                    </p>
                    <p className="mt-1 text-xs text-text-muted">
                      {item.helper}
                    </p>
                    <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                      {sourceCount[id]} sources
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {loading ? (
            <div className="flex min-h-[260px] items-center justify-center rounded-2xl border border-border bg-bg-surface/95 shadow-xl backdrop-blur-xl">
              <Loader2 className="h-6 w-6 animate-spin text-accent-primary" />
            </div>
          ) : error ? (
            <div className="rounded-2xl border border-semantic-danger/40 bg-semantic-danger-container p-4 text-sm text-semantic-danger shadow-xl">
              {error}
            </div>
          ) : (
            <section className="rounded-2xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl md:p-5">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-lg font-bold text-text-primary">
                  {collectionMeta[activeCollection].label}
                </h2>
                <span className="rounded-full border border-border-subtle bg-bg-base px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                  {sourceCount[activeCollection]} items
                </span>
              </div>

              {activeCollection === "reading" ||
              activeCollection === "audiobook" ? (
                <>
                  <div className="mb-4 flex flex-wrap gap-2">
                    {readingSources.map((source) => {
                      const currentSourceId =
                        activeCollection === "reading"
                          ? activeReadingSourceId
                          : activeAudiobookSourceId;
                      const active = source.source_id === currentSourceId;
                      return (
                        <button
                          key={source.source_id}
                          type="button"
                          onClick={() =>
                            activeCollection === "reading"
                              ? switchReadingSource(source.source_id)
                              : switchAudiobookSource(source.source_id)
                          }
                          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${
                            active
                              ? "border-accent-primary/40 bg-bg-elevated text-text-primary"
                              : "border-border-subtle bg-bg-surface text-text-muted hover:border-border"
                          }`}
                        >
                          <span className="max-w-[220px] truncate">
                            {source.name}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {readingBooksLoading[
                    activeCollection === "reading"
                      ? activeReadingSourceId || ""
                      : activeAudiobookSourceId || ""
                  ] ? (
                    <div className="flex min-h-[180px] items-center justify-center rounded-xl border border-border bg-bg-elevated/80">
                      <Loader2 className="h-5 w-5 animate-spin text-accent-primary" />
                    </div>
                  ) : null}

                  {!readingBooksLoading[
                    activeCollection === "reading"
                      ? activeReadingSourceId || ""
                      : activeAudiobookSourceId || ""
                  ] &&
                  (activeCollection === "reading"
                    ? readingBookCards.length > 0
                    : audiobookBookCards.length > 0) ? (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                      {(activeCollection === "reading"
                        ? readingBookCards
                        : audiobookBookCards
                      ).map((book) => (
                        <button
                          key={book.id}
                          type="button"
                          onClick={() => navigate(book.path)}
                          className="group flex flex-col text-left"
                        >
                          <div
                            className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${book.coverTone} shadow-sm transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-lg`}
                          >
                            {book.coverImage ? (
                              <div
                                className="absolute inset-0 bg-cover bg-center"
                                style={{
                                  backgroundImage: `url("${book.coverImage.replaceAll('"', "%22")}")`,
                                }}
                              />
                            ) : (
                              <>
                                <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.32),transparent_42%)]" />
                                <div className="absolute inset-x-2 top-8 rounded-lg border border-border-default/55 bg-bg-surface/82 p-2.5 backdrop-blur-sm">
                                  <p className="line-clamp-2 text-[11px] font-bold leading-tight text-text-primary">
                                    {book.title}
                                  </p>
                                  <p className="mt-1 line-clamp-1 text-[9px] font-medium uppercase tracking-wide text-text-muted">
                                    {book.subtitle}
                                  </p>
                                </div>
                              </>
                            )}

                            <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/35 via-transparent to-bg-elevated/35" />
                            <div className="absolute left-2 top-2 inline-flex items-center rounded-full border border-border-default bg-bg-surface/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
                              {activeCollection === "reading"
                                ? "BOOK"
                                : "AUDIO"}
                            </div>
                            <div className="absolute inset-x-3 bottom-3 flex items-end justify-between text-text-inverse">
                              <span className="text-2xl font-bold tracking-tight">
                                {book.coverGlyph}
                              </span>
                            </div>
                          </div>

                          <div className="mt-2 min-h-[38px]">
                            <p className="truncate text-sm font-bold text-text-primary">
                              {book.title}
                            </p>
                            <p className="truncate text-xs text-text-muted">
                              {book.subtitle}
                            </p>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : activeSources.length > 0 ? (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {activeSources.map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      onClick={() => navigate(source.path)}
                      className="group flex flex-col text-left"
                    >
                      <div
                        className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${source.coverTone} shadow-sm transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-lg`}
                      >
                        {source.coverImage ? (
                          <div
                            className="absolute inset-0 bg-cover bg-center"
                            style={{
                              backgroundImage: `url("${source.coverImage.replaceAll('"', "%22")}")`,
                            }}
                          />
                        ) : (
                          <>
                            <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.32),transparent_42%)]" />
                            <div className="absolute inset-x-2 top-8 rounded-lg border border-border-default/55 bg-bg-surface/82 p-2.5 backdrop-blur-sm">
                              <p className="line-clamp-2 text-[11px] font-bold leading-tight text-text-primary">
                                {source.title}
                              </p>
                              <p className="mt-1 line-clamp-1 text-[9px] font-medium uppercase tracking-wide text-text-muted">
                                {source.subtitle}
                              </p>
                            </div>
                          </>
                        )}

                        <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/35 via-transparent to-bg-elevated/35" />
                        <div className="absolute left-2 top-2 inline-flex items-center rounded-full border border-border-default bg-bg-surface/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
                          {source.label}
                        </div>
                        <div className="absolute inset-x-3 bottom-3 flex items-end justify-between text-text-inverse">
                          <span className="text-2xl font-bold tracking-tight">
                            {source.coverGlyph}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2 min-h-[38px]">
                        <p className="truncate text-sm font-bold text-text-primary">
                          {source.title}
                        </p>
                        <p className="truncate text-xs text-text-muted">
                          {source.subtitle}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}

              {(activeCollection === "reading" ||
                activeCollection === "audiobook") &&
              readingSources.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-default bg-bg-elevated/80 p-5 text-sm text-text-muted">
                  No subscribed sources yet. Go to Discover and subscribe first.
                </p>
              ) : null}

              {activeCollection === "reading" &&
              readingSources.length > 0 &&
              !readingBooksLoading[activeReadingSourceId || ""] &&
              readingBookCards.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-default bg-bg-elevated/80 p-5 text-sm text-text-muted">
                  No books found for the selected reading source.
                </p>
              ) : null}

              {activeCollection === "audiobook" &&
              readingSources.length > 0 &&
              !readingBooksLoading[activeAudiobookSourceId || ""] &&
              audiobookBookCards.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-default bg-bg-elevated/80 p-5 text-sm text-text-muted">
                  No audiobook resources found for the selected source.
                </p>
              ) : null}

              {activeCollection === "podcast" && activeSources.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-default bg-bg-elevated/80 p-5 text-sm text-text-muted">
                  No podcast feeds found.
                </p>
              ) : null}
            </section>
          )}
        </main>
      </div>
    </>
  );
}
