import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  BookOpen,
  Check,
  ChevronDown,
  Download,
  Headphones,
  Images,
  Loader2,
  MoreHorizontal,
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

const formatSourceTypeLabel = (sourceType: LocalSourceLibrarySource["source_type"]) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "visual-reading") return "Visual Reading";
  return "Audiobook";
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

function ActiveSourceSelector({
  activeSource,
  sources,
  onSelect,
}: {
  activeSource: LocalSourceLibrarySource | null;
  sources: LocalSourceLibrarySource[];
  onSelect: (sourceId: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const sourceMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!sourceMenuRef.current?.contains(target)) setIsOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  return (
    <div ref={sourceMenuRef} className="relative z-40">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="w-full rounded-xl border border-border bg-surface-raised px-3 py-2.5 pr-10 text-left shadow-sm transition-colors hover:border-border-hover focus:border-action-primary-bg/50 focus:outline-none focus:ring-2 focus:ring-action-primary-bg/20"
      >
        <p className="truncate text-sm font-semibold text-text-primary">
          {activeSource?.title ?? "Select source"}
        </p>
        <p className="mt-0.5 truncate text-xs text-text-muted">
          {activeSource?.summary ||
            (activeSource ? formatSourceTypeLabel(activeSource.source_type) : "No source selected")}
        </p>
      </button>
      <ChevronDown
        className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted transition-transform ${
          isOpen ? "rotate-180" : ""
        }`}
      />

      {isOpen ? (
        <div className="absolute z-[120] mt-2 w-full overflow-hidden rounded-xl border border-border bg-surface-card shadow-2xl">
          <div className="max-h-72 overflow-y-auto p-1.5">
            {sources.map((source) => {
              const active = source.source_id === activeSource?.source_id;
              return (
                <button
                  key={source.source_id}
                  type="button"
                  onClick={() => {
                    onSelect(source.source_id);
                    setIsOpen(false);
                  }}
                  className={`mb-1 w-full rounded-lg border px-3 py-2 text-left last:mb-0 ${
                    active
                      ? "border-action-primary-bg/40 bg-action-primary-bg/10"
                      : "border-transparent hover:border-border hover:bg-surface-raised"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-semibold text-text-primary">
                      {source.title}
                    </p>
                    <span className="rounded-full border border-border-default bg-surface-canvas px-2 py-0.5 text-[10px] uppercase tracking-wide text-text-muted">
                      {formatSourceTypeLabel(source.source_type)}
                    </span>
                  </div>
                  {source.summary ? (
                    <p className="mt-0.5 truncate text-xs text-text-muted">
                      {source.summary}
                    </p>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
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
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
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
            className="group relative flex h-full flex-col rounded-2xl border border-border bg-surface-card/95 p-3 shadow-xl backdrop-blur-xl transition-all hover:-translate-y-0.5 hover:border-action-primary-bg/35"
          >
            <div
              className={`relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${getShelfBookAccent(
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
                  <div className="absolute inset-x-3 top-6 rounded-lg border border-border-default/60 bg-surface-card/80 px-2.5 py-2 text-center backdrop-blur-sm">
                    <CoverFallbackIcon className="mx-auto h-5 w-5 text-text-primary" />
                    <p className="mt-2 line-clamp-2 text-[11px] font-semibold leading-tight text-text-primary">
                      {item.title}
                    </p>
                  </div>
                </div>
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-surface-inverse/35 via-transparent to-surface-raised/25" />
              <span className="absolute bottom-3 left-3 text-lg font-bold tracking-tight text-text-inverse/95">
                {getShelfBookMonogram(item.title)}
              </span>
              <div className="absolute right-2 top-2 z-20 flex items-center gap-1.5">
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

            <div className="mt-3 space-y-2">
              <h3 className="line-clamp-2 text-sm font-semibold leading-5 text-text-primary">
                {item.title}
              </h3>
              <p className="text-xs text-text-muted">
                {formatShelfItemTime(item, download)}
              </p>
              <div>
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
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 opacity-[0.02] pointer-events-none"
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        <main className="relative z-10 mx-auto w-full max-w-6xl px-4 py-4 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:px-8 md:py-8 md:pb-12">
          <div className="mb-5 md:mb-6">
            <h1 className="text-4xl font-serif font-bold tracking-tight text-text-primary md:text-5xl">
              Local Library
            </h1>
            <p className="mt-2 text-sm text-text-muted">
              Browse local books, comics, and audiobooks from your content library.
            </p>
          </div>

          {message ? (
            <div className="mb-4 rounded-xl border border-border bg-surface-card/95 px-4 py-3 text-sm text-text-muted shadow-lg backdrop-blur-xl">
              {message}
            </div>
          ) : null}

          {loading ? (
            <div className="flex min-h-[16rem] items-center justify-center rounded-2xl border border-border bg-surface-card/95 p-6 text-sm text-text-muted shadow-xl backdrop-blur-xl">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading sources...
              </span>
            </div>
          ) : sources.length > 0 ? (
            <>
              <div className="relative z-40 mb-5 rounded-2xl border border-border bg-surface-card/95 p-4 shadow-xl backdrop-blur-xl">
                <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
                  <div className="w-full md:max-w-xl">
                    <label className="mb-2 block text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Active Source
                    </label>
                    <ActiveSourceSelector
                      activeSource={activeSource}
                      sources={sources}
                      onSelect={setActiveSourceId}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadData()}
                    className="inline-flex h-10 items-center justify-center rounded-full border border-action-primary-bg/40 bg-action-primary-bg px-5 text-sm font-semibold text-text-inverse shadow-lg shadow-action-primary-bg/20"
                    disabled={loading}
                  >
                    Refresh Shelf
                  </button>
                </div>
              </div>

              {activeSource && activeSource.items.length > 0 ? (
                <LocalShelfGrid
                  activeSourceType={activeSource.source_type}
                  downloadByItemId={downloadByItemId}
                  items={activeSource.items}
                  onOpen={handleOpen}
                />
              ) : (
                <div className="rounded-2xl border border-dashed border-border-default bg-surface-card/85 p-6 text-sm text-text-muted shadow-xl backdrop-blur-xl">
                  No items in this source shelf yet.
                </div>
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-border bg-surface-card/95 p-5 shadow-xl backdrop-blur-xl">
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
