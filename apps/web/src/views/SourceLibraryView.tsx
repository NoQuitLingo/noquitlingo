import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  BookOpen,
  Check,
  Download,
  Headphones,
  Images,
  Loader2,
  MoreHorizontal,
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
  coverOverlayActionButtonBaseClass,
  coverOverlayActionButtonDefaultClass,
  coverOverlayActionMenuButtonClass,
  coverOverlayActionStateClass,
} from "./shared/coverActionStyles";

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

const getShelfModeCapabilityTone = (capability: string) => {
  if (capability === "native") {
    return "border-action-primary-bg/45 bg-action-primary-bg/10 text-action-primary-bg";
  }
  return "border-border-default bg-surface-card text-text-secondary";
};

const formatShelfModeLabel = (mode: string) => {
  if (mode === "sentence_study") return "Sentence Study";
  return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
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

function LocalShelfGrid({
  activeSourceType,
  downloadByItemId,
  items,
  onOpen,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  downloadByItemId: Map<number, SourceDownloadItem>;
  items: SourceShelfItem[];
  onOpen: (itemDbId: number, mode: string) => Promise<void>;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] lg:gap-4">
      {items.map((item, index) => {
        const entries = Object.entries(item.mode_capabilities ?? {});
        const actionableEntries = [...entries]
          .sort((a, b) => {
            const rankDiff =
              getShelfModeCapabilityRank(b[1]) - getShelfModeCapabilityRank(a[1]);
            if (rankDiff !== 0) return rankDiff;
            return a[0].localeCompare(b[0]);
          })
          .filter(([, capability]) => capability !== "unsupported");
        const download = downloadByItemId.get(item.item_db_id) ?? null;
        const coverImageUrl = resolveListCoverImageUrl(item);
        const CoverFallbackIcon =
          activeSourceType === "audiobook"
            ? Headphones
            : activeSourceType === "visual-reading"
              ? Images
              : BookOpen;

        return (
          <div
            key={item.item_db_id}
            className="group relative flex h-full flex-col rounded-lg border border-border bg-surface-card p-2.5 shadow-soft transition-all hover:-translate-y-0.5 hover:border-action-primary-bg/35 hover:shadow-card"
          >
            <div
              className={`relative aspect-[2/3] overflow-hidden rounded-md border border-border-default bg-gradient-to-br ${getShelfBookAccent(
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
              <div className="absolute right-2 top-2 z-20 flex items-center gap-1">
                <span
                  className={`${coverOverlayActionButtonBaseClass} ${
                    download?.status === "completed"
                      ? coverOverlayActionStateClass.completed
                      : coverOverlayActionButtonDefaultClass
                  }`}
                  title={download?.status === "completed" ? "Downloaded" : "Local source"}
                  aria-label={download?.status === "completed" ? "Downloaded" : "Local source"}
                >
                  {download?.status === "completed" ? (
                    <Check className="h-4 w-4" strokeWidth={2.75} />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                </span>
                <span className={coverOverlayActionMenuButtonClass} aria-hidden="true">
                  <MoreHorizontal className="h-4 w-4" />
                </span>
              </div>
            </div>

            <div className="mt-3 flex flex-1 flex-col gap-2">
              <h3 className="line-clamp-2 min-h-10 text-sm font-semibold leading-5 text-text-primary [overflow-wrap:anywhere]">
                {item.title}
              </h3>
              <p className="text-xs text-text-muted">
                {formatShelfItemTime(item, download)}
              </p>
              <div className="mt-auto">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                  Open In
                </span>
                {actionableEntries.length > 0 ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {actionableEntries.map(([mode, capability]) => (
                      <button
                        key={`${item.item_db_id}-${mode}`}
                        type="button"
                        onClick={() => void onOpen(item.item_db_id, mode)}
                        className={`inline-flex min-h-7 min-w-0 max-w-full items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold transition-colors hover:border-action-primary-bg/55 ${getShelfModeCapabilityTone(
                          capability,
                        )}`}
                      >
                        <span className="block truncate">{formatShelfModeLabel(mode)}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1 text-xs text-text-muted">No available mode.</p>
                )}
              </div>
            </div>
          </div>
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
                  onSelect={setActiveSourceId}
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
                    onOpen={handleOpen}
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
      </div>
    </div>
  );
}
