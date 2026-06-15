import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  BookOpen,
  ChevronLeft,
  Headphones,
  Images,
  Loader2,
  Target,
  RefreshCw,
} from "lucide-react";
import {
  type LocalSourceLibrarySource,
  type SourceDownloadItem,
  type SourceShelfItem,
  sourcesApi,
} from "@lumoralingo/api";

import AppTopNav from "../components/layout/AppTopNav";
import { resolveListCoverImageUrl } from "../utils/coverResource";
import {
  backButtonClass,
  CoverCard,
} from "./navDashboard/coverCard";
import type { LearningMode, SourceCard } from "./navDashboard/types";

const formatItemCount = (count: number) => `${count} ${count === 1 ? "item" : "items"}`;

const formatCompactCount = (count: number) => {
  if (count >= 1000) return `${Math.floor(count / 100) / 10}k`;
  return String(count);
};

const formatSourceTypeShortLabel = (
  sourceType: LocalSourceLibrarySource["source_type"],
) => {
  if (sourceType === "reading") return "Books";
  if (sourceType === "visual-reading") return "Comics";
  return "Audio";
};

const getSourceIcon = (sourceType: LocalSourceLibrarySource["source_type"]) => {
  if (sourceType === "audiobook") return Headphones;
  if (sourceType === "visual-reading") return Images;
  return BookOpen;
};

const BUILTIN_LOCAL_SOURCE_IDS = new Set([
  "builtin:reading:local",
  "builtin:visual-reading:local",
  "builtin:audiobook:local",
]);

const isBuiltinLocalSource = (source: LocalSourceLibrarySource) =>
  BUILTIN_LOCAL_SOURCE_IDS.has(source.source_id);

const getShelfBookAccent = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const variants = [
    "from-action-primary-bg/90 to-action-secondary-bg/75",
    "from-action-secondary-bg/90 to-status-info-fg/75",
    "from-status-success-fg/90 to-action-primary-bg/70",
    "from-status-warning-fg/90 to-action-primary-bg/70",
    "from-status-info-fg/85 to-action-secondary-bg/80",
  ];
  return variants[n % variants.length];
};

const getShelfBookMonogram = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
};

const getShelfModeCapabilityRank = (capability: string) => {
  if (capability === "native") return 3;
  if (capability === "derivable") return 2;
  if (capability === "unsupported") return 1;
  return 0;
};

const formatShelfModeLabel = (mode: string) => {
  if (mode === "sentence_study") return "Sentence Study";
  return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
};

const getShelfModeDescription = (mode: string) => {
  if (mode === "reading") return "Open the local reading workspace for this book.";
  if (mode === "sentence_study") return "Study this book through sentence-level practice.";
  if (mode === "visual_reading") return "Open the visual reader with saved page progress.";
  if (mode === "audiobook_casual") return "Listen casually from the audiobook player.";
  if (mode === "audiobook_timeline") return "Study the audiobook with timeline subtitles.";
  return "Open this item in the selected learning mode.";
};

const getShelfModeIcon = (mode: string) => {
  if (mode === "sentence_study") return Target;
  if (mode.startsWith("audiobook")) return Headphones;
  if (mode === "visual_reading") return Images;
  return BookOpen;
};

const getCollectionIdForShelf = (
  sourceType: LocalSourceLibrarySource["source_type"] | undefined,
): SourceCard["collectionId"] => {
  if (sourceType === "audiobook") return "audiobook";
  if (sourceType === "visual-reading") return "visual-reading";
  return "reading";
};

const getSourceTypeForShelf = (
  sourceType: LocalSourceLibrarySource["source_type"] | undefined,
): SourceCard["sourceType"] => {
  if (sourceType === "audiobook") return "audiobook";
  if (sourceType === "visual-reading") return "comic";
  return "epub";
};

const formatShelfItemTime = (
  item: SourceShelfItem,
  download: SourceDownloadItem | null,
) => {
  const value =
    download?.updated_at || download?.created_at || item.published_at || item.updated_at;
  if (!value) return "No local timestamp";
  const ts = new Date(value);
  if (Number.isNaN(ts.getTime())) return "No local timestamp";
  return ts.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

const countAvailableModes = (source: LocalSourceLibrarySource | null) => {
  if (!source) return 0;
  if (source.source_type === "visual-reading" && source.items.length > 0) return 1;
  const modes = new Set<string>();
  for (const item of source.items) {
    for (const [mode, capability] of Object.entries(item.mode_capabilities ?? {})) {
      if (capability !== "unsupported") modes.add(mode);
    }
  }
  return modes.size;
};

function SourceSwitcher({
  activeSourceId,
  sources,
  onSelect,
}: {
  activeSourceId: string | null;
  sources: LocalSourceLibrarySource[];
  onSelect: (sourceId: string) => void;
}) {
  return (
    <div
      className="flex flex-wrap gap-1 rounded-full border border-border bg-surface-card p-1 shadow-soft"
      role="group"
      aria-label="Source shelves"
    >
      {sources.map((source) => {
        const active = source.source_id === activeSourceId;
        const Icon = getSourceIcon(source.source_type);
        return (
          <button
            key={source.source_id}
            type="button"
            aria-label={`${formatSourceTypeShortLabel(source.source_type)} shelf, ${formatItemCount(source.items.length)}`}
            aria-pressed={active}
            onClick={() => onSelect(source.source_id)}
            className={`inline-flex min-w-[5.5rem] flex-1 items-center justify-center gap-1.5 rounded-full px-2 py-2 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25 sm:gap-2 sm:px-3 sm:text-sm ${
              active
                ? "bg-action-primary-bg text-text-inverse"
                : "text-text-secondary hover:bg-surface-raised hover:text-text-primary"
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate">{formatSourceTypeShortLabel(source.source_type)}</span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none ${
                active
                  ? "bg-surface-card/18 text-text-inverse"
                  : "bg-surface-canvas text-text-muted"
              }`}
            >
              {formatCompactCount(source.items.length)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function buildLocalShelfSourceCard({
  activeSourceType,
  download,
  item,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  download: SourceDownloadItem | null;
  item: SourceShelfItem;
}): SourceCard {
  return {
    id: `local:${item.item_db_id}`,
    sourceType: getSourceTypeForShelf(activeSourceType),
    itemId: item.item_id,
    collectionId: getCollectionIdForShelf(activeSourceType),
    title: item.title,
    subtitle: formatShelfItemTime(item, download),
    summary: item.summary || "Local library item ready for learning.",
    stat: formatShelfItemTime(item, download),
    coverGlyph: getShelfBookMonogram(item.title),
    coverTone: getShelfBookAccent(item.title),
    coverImage: resolveListCoverImageUrl(item) || undefined,
  };
}

function buildLocalShelfModes(item: SourceShelfItem): LearningMode[] {
  const entries = Object.entries(item.mode_capabilities ?? {});
  return [...entries]
    .sort((a, b) => {
      const rankDiff = getShelfModeCapabilityRank(b[1]) - getShelfModeCapabilityRank(a[1]);
      if (rankDiff !== 0) return rankDiff;
      return a[0].localeCompare(b[0]);
    })
    .filter(([, capability]) => capability !== "unsupported")
    .map(([mode]) => ({
      id: mode,
      title: formatShelfModeLabel(mode),
      description: getShelfModeDescription(mode),
      path: mode,
      icon: getShelfModeIcon(mode),
    }));
}

function LocalShelfDetail({
  activeSourceType,
  download,
  item,
  onBack,
  onOpen,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  download: SourceDownloadItem | null;
  item: SourceShelfItem;
  onBack: () => void;
  onOpen: (itemDbId: number, mode: string) => Promise<void>;
}) {
  const sourceCard = buildLocalShelfSourceCard({ activeSourceType, download, item });
  const sourceModes = buildLocalShelfModes(item);

  return (
    <main className="relative z-10 mx-auto w-full max-w-5xl px-3 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] pt-4 sm:px-5 sm:pb-20 sm:pt-8 lg:px-10">
      <button type="button" onClick={onBack} className={`${backButtonClass} mb-6`}>
        <ChevronLeft className="h-4 w-4" />
        <span>Back to Library</span>
      </button>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-8">
        <div className="mx-auto w-full max-w-[128px] lg:mx-0 lg:max-w-none">
          <CoverCard item={sourceCard} imagePriority={sourceCard.coverImage ? "high" : undefined} />
        </div>
        <div>
          <p className="mb-3 inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-canvas px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
            {formatSourceTypeShortLabel(activeSourceType ?? "reading")}
          </p>
          <h1 className="mb-2 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-5xl">
            {item.title}
          </h1>
          <p className="mb-6 max-w-2xl text-sm leading-relaxed text-text-secondary sm:mb-8 sm:text-base">
            {sourceCard.summary}
          </p>

          <div className="mb-3 flex items-center justify-between sm:mb-4">
            <h2 className="text-lg font-bold text-text-primary">Study Modes</h2>
            <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Select to start
            </span>
          </div>

          {sourceModes.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {sourceModes.map((mode) => {
                const ModeIcon = mode.icon;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => void onOpen(item.item_db_id, mode.path)}
                    className="group rounded-2xl border border-border bg-surface-card/95 p-4 text-left shadow-soft backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-action-primary-bg/30 hover:shadow-card"
                  >
                    <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-surface-canvas text-text-primary transition group-hover:bg-action-primary-bg group-hover:text-text-inverse">
                      <ModeIcon className="h-5 w-5" />
                    </div>
                    <p className="mb-1 font-bold text-text-primary">{mode.title}</p>
                    <p className="text-sm text-text-muted">{mode.description}</p>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="rounded-2xl border border-border-default bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft">
              No available mode.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}

function LocalShelfGrid({
  activeSourceType,
  downloadByItemId,
  items,
  onSelectItem,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  downloadByItemId: Map<number, SourceDownloadItem>;
  items: SourceShelfItem[];
  onSelectItem: (item: SourceShelfItem) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] lg:gap-4">
      {items.map((item, index) => {
        const download = downloadByItemId.get(item.item_db_id) ?? null;
        const coverImageUrl = resolveListCoverImageUrl(item);
        const CoverFallbackIcon =
          activeSourceType === "audiobook"
            ? Headphones
            : activeSourceType === "visual-reading"
              ? Images
              : BookOpen;

        return (
          <button
            key={item.item_db_id}
            type="button"
            aria-label={`Open ${item.title}${activeSourceType === "visual-reading" ? "" : " details"}`}
            onClick={() => onSelectItem(item)}
            className="group flex h-full flex-col text-left transition-all hover:-translate-y-0.5 focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25"
          >
            <div
              className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-gradient-to-br shadow-soft transition-all group-hover:shadow-card ${getShelfBookAccent(
                item.title,
              )}`}
            >
              {coverImageUrl ? (
                <img
                  src={coverImageUrl}
                  alt={item.title}
                  loading={index === 0 ? "eager" : "lazy"}
                  decoding="async"
                  fetchPriority={index === 0 ? "high" : "auto"}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.3),transparent_42%)]">
                  <div className="absolute inset-x-3 top-5 rounded-md border border-border-default/60 bg-surface-card/80 px-2.5 py-2 text-center backdrop-blur-sm">
                    <CoverFallbackIcon className="mx-auto h-5 w-5 text-text-primary" />
                    <p className="mt-2 line-clamp-2 text-[11px] font-semibold leading-tight text-text-primary [overflow-wrap:anywhere]">
                      {item.title}
                    </p>
                  </div>
                </div>
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/35 via-transparent to-surface-raised/25" />
              <span className="absolute bottom-2 left-2 text-base font-bold text-text-inverse/95">
                {getShelfBookMonogram(item.title)}
              </span>
            </div>

            <div className="mt-2 flex flex-1 flex-col gap-1 sm:mt-3">
              <h3 className="line-clamp-2 min-h-10 text-sm font-semibold leading-5 text-text-primary [overflow-wrap:anywhere]">
                {item.title}
              </h3>
              <p className="text-xs text-text-muted">
                {formatShelfItemTime(item, download)}
              </p>
            </div>
          </button>
        );
      })}
    </div>
  );
}

export default function SourceLibraryView() {
  const navigate = useNavigate();
  const [sources, setSources] = useState<LocalSourceLibrarySource[]>([]);
  const [downloads, setDownloads] = useState<SourceDownloadItem[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setMessage(null);
    try {
      const [library, downloadList] = await Promise.all([
        sourcesApi.getLocalSourceLibrary(),
        sourcesApi.listDownloads(),
      ]);
      const nextSources = Array.isArray(library.sources)
        ? library.sources.filter(isBuiltinLocalSource)
        : [];
      setSources(nextSources);
      setDownloads(Array.isArray(downloadList.items) ? downloadList.items : []);
      setActiveSourceId((current) =>
        current && nextSources.some((source) => source.source_id === current)
          ? current
          : nextSources[0]?.source_id ?? null,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Failed to load sources.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeSource = useMemo(
    () => sources.find((source) => source.source_id === activeSourceId) ?? null,
    [activeSourceId, sources],
  );
  const downloadByItemId = useMemo(() => {
    const map = new Map<number, SourceDownloadItem>();
    for (const item of downloads) map.set(item.item_db_id, item);
    return map;
  }, [downloads]);
  const activeItemCount = activeSource?.items.length ?? 0;
  const activeModeCount = useMemo(
    () => countAvailableModes(activeSource),
    [activeSource],
  );
  const selectedItem = useMemo(
    () =>
      selectedItemId == null
        ? null
        : activeSource?.items.find((item) => item.item_db_id === selectedItemId) ?? null,
    [activeSource, selectedItemId],
  );

  useEffect(() => {
    if (selectedItemId != null && !selectedItem) {
      setSelectedItemId(null);
    }
  }, [selectedItem, selectedItemId]);

  const handleSelectSource = useCallback((sourceId: string) => {
    setActiveSourceId(sourceId);
    setSelectedItemId(null);
  }, []);

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      if (activeSource?.source_type === "visual-reading") {
        navigate(`/comic/${encodeURIComponent(item.item_id)}`);
        return;
      }
      setSelectedItemId(item.item_db_id);
    },
    [activeSource?.source_type, navigate],
  );

  const handleOpen = useCallback(
    async (itemDbId: number, mode: string) => {
      try {
        const data = await sourcesApi.openItem(itemDbId, mode);
        const query = new URLSearchParams(data.query ?? {}).toString();
        navigate(query ? `${data.path}?${query}` : data.path);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Failed to open mode.");
      }
    },
    [navigate],
  );

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
      <AppTopNav activeTab="sources" />
      <div className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain">
        <div className="fixed inset-x-0 top-0 h-56 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-transparent" />
        <div
          className="fixed inset-0 opacity-[0.025] pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        {selectedItem && activeSource ? (
          <LocalShelfDetail
            activeSourceType={activeSource.source_type}
            download={downloadByItemId.get(selectedItem.item_db_id) ?? null}
            item={selectedItem}
            onBack={() => setSelectedItemId(null)}
            onOpen={handleOpen}
          />
        ) : (
        <main className="relative z-10 mx-auto w-full max-w-7xl px-3 py-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] sm:px-4 md:px-8 md:py-7 md:pb-12">
          <header className="mb-3 flex items-start justify-between gap-3 sm:mb-4 lg:mb-5 lg:items-end">
            <div className="min-w-0">
              <h1 className="text-[1.8rem] font-serif font-bold leading-none text-text-primary sm:text-3xl md:text-4xl">
                Local Library
              </h1>
            </div>
            <button
              type="button"
              aria-label="Refresh shelf"
              onClick={() => void loadData()}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-action-primary-bg/40 bg-action-primary-bg text-text-inverse shadow-accent transition-colors hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-70 sm:h-10 sm:w-auto sm:gap-2 sm:px-4 sm:text-sm sm:font-semibold"
              disabled={loading}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh Shelf</span>
            </button>
          </header>

          {message ? (
            <div className="mb-4 rounded-lg border border-border bg-surface-card px-4 py-3 text-sm text-text-muted shadow-soft">
              {message}
            </div>
          ) : null}

          {loading ? (
            <div className="flex min-h-[16rem] items-center justify-center rounded-lg border border-border bg-surface-card p-6 text-sm text-text-muted shadow-soft">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading sources...
              </span>
            </div>
          ) : sources.length > 0 ? (
            <>
              <section className="mb-4 sm:mb-5" aria-labelledby="source-shelf-heading">
                <h2 id="source-shelf-heading" className="sr-only">
                  Shelves
                </h2>
                <SourceSwitcher
                  activeSourceId={activeSourceId}
                  sources={sources}
                  onSelect={handleSelectSource}
                />
                {activeSource ? (
                  <p className="mt-2 truncate text-xs text-text-muted">
                    <span className="font-semibold text-text-secondary">
                      {activeSource.title}
                    </span>
                    <span aria-hidden="true"> - </span>
                    {formatItemCount(activeItemCount)}
                    <span aria-hidden="true"> - </span>
                    {activeModeCount} modes
                  </p>
                ) : null}
              </section>

              {activeSource && activeSource.items.length > 0 ? (
                <section aria-label={`${activeSource.title} shelf items`}>
                  <LocalShelfGrid
                    activeSourceType={activeSource.source_type}
                    downloadByItemId={downloadByItemId}
                    items={activeSource.items}
                    onSelectItem={handleSelectItem}
                  />
                </section>
              ) : (
                <div className="rounded-lg border border-dashed border-border-default bg-surface-card p-6 text-sm text-text-muted shadow-soft">
                  No items in this source shelf yet.
                </div>
              )}
            </>
          ) : (
            <div className="rounded-lg border border-border bg-surface-card p-5 shadow-soft">
              <h2 className="text-lg font-semibold text-text-primary">
                No local library sources
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                Add content under the configured local library folders, then refresh the shelf.
              </p>
            </div>
          )}
        </main>
        )}
      </div>
    </div>
  );
}
