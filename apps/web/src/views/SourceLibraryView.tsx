import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  BookOpen,
  Headphones,
  Images,
  Loader2,
  Search,
  Target,
  RefreshCw,
  X,
} from "lucide-react";
import {
  type LocalSourceLibraryCollection,
  type LocalSourceLibrarySource,
  type SourceShelfItem,
} from "@lumoralingo/api";
import { useSourceShelfSearch } from "@lumoralingo/shared";

import AppTopNav from "../components/layout/AppTopNav";
import { BackIconButton } from "../components/ui";
import { resolveListCoverImageUrl } from "../utils/coverResource";
import { sourceLibraryAdapter } from "../utils/sourceLibraryAdapter";
import { CoverCard } from "./navDashboard/coverCard";
import type { LearningMode, SourceCard } from "./navDashboard/types";
import { LibraryCollectionOrganizer } from "./sourceLibrary/LibraryCollectionOrganizer";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import { libraryActivity } from "@lumoralingo/shared/current-activity";
import { resolveWebActionFailure } from "../utils/actionFailureReporting";

const formatItemCount = (count: number) =>
  `${count} ${count === 1 ? "item" : "items"}`;

const formatCompactCount = (count: number) => {
  if (count >= 1000) return `${Math.floor(count / 100) / 10}k`;
  return String(count);
};

const getSearchParamValue = (params: URLSearchParams, key: string) => {
  const value = params.get(key)?.trim();
  return value || null;
};

const formatSourceTypeShortLabel = (
  sourceType: LocalSourceLibrarySource["source_type"],
) => {
  if (sourceType === "reading") return "Books";
  if (sourceType === "podcast") return "Podcasts";
  if (sourceType === "visual-reading") return "Comics";
  return "Audio";
};

const formatShelfSearchNoun = (
  sourceType: LocalSourceLibrarySource["source_type"] | undefined,
) => {
  if (sourceType === "visual-reading") return "comics";
  if (sourceType === "audiobook") return "audio";
  if (sourceType === "podcast") return "podcasts";
  return "books";
};

const getSourceIcon = (sourceType: LocalSourceLibrarySource["source_type"]) => {
  if (sourceType === "audiobook" || sourceType === "podcast") return Headphones;
  if (sourceType === "visual-reading") return Images;
  return BookOpen;
};

const BUILTIN_LOCAL_READING_SOURCE_ID = "builtin:reading:local";

const BUILTIN_LOCAL_SOURCE_IDS = new Set([
  BUILTIN_LOCAL_READING_SOURCE_ID,
  "builtin:podcast:local",
  "builtin:visual-reading:local",
  "builtin:audiobook:local",
]);

const LOCAL_LIBRARY_PAGE_SIZE = 36;

const isBuiltinLocalSource = (source: LocalSourceLibrarySource) =>
  BUILTIN_LOCAL_SOURCE_IDS.has(source.source_id);

const mergeLocalSourceItems = (
  existing: SourceShelfItem[],
  incoming: SourceShelfItem[],
) => {
  const seen = new Set(existing.map((item) => item.item_db_id));
  return [
    ...existing,
    ...incoming.filter((item) => !seen.has(item.item_db_id)),
  ];
};

type LibraryCollectionOption = {
  count: number;
  key: string;
  label: string;
  matchRules: LocalSourceLibraryCollection["match_rules"];
  summary?: string | null;
};

const libraryCollectionMatchesItem = (
  item: SourceShelfItem,
  option: LibraryCollectionOption,
) => {
  const itemIds = option.matchRules?.item_ids ?? [];
  if (itemIds.includes(item.item_id)) return true;

  const folderKey = item.library_folder?.folder_key?.trim();
  if (!folderKey) return false;
  const exactKeys = option.matchRules?.folder_keys ?? [];
  if (exactKeys.includes(folderKey)) return true;
  const prefixes = option.matchRules?.folder_prefixes ?? [];
  return prefixes.some(
    (prefix) => folderKey === prefix || folderKey.startsWith(`${prefix}/`),
  );
};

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
  if (mode === "reading")
    return "Open the local reading workspace for this book.";
  if (mode === "podcast")
    return "Open the local podcast library for this feed.";
  if (mode === "sentence_study")
    return "Study this book through sentence-level practice.";
  if (mode === "visual_reading")
    return "Open the visual reader with saved page progress.";
  if (mode === "audiobook_casual")
    return "Listen casually from the audiobook player.";
  if (mode === "audiobook_timeline")
    return "Study the audiobook with timeline subtitles.";
  return "Open this item in the selected learning mode.";
};

const READING_INDEX_PENDING_STATUSES = new Set([
  "discovered",
  "queued",
  "indexing",
]);
const READING_INDEX_BLOCKING_STATUSES = new Set([
  ...READING_INDEX_PENDING_STATUSES,
  "failed",
  "migration_blocked",
  "pending_materialization",
]);
const READING_INDEX_ACTIVE_POLL_MS = 2000;
const READING_INDEX_IDLE_POLL_MS = 10000;

const normalizeShelfIndexStatus = (item: SourceShelfItem) => {
  const status = item.index_status?.trim();
  return status || null;
};

const isDrmIndexFailure = (item: SourceShelfItem) =>
  item.index_error?.toLowerCase().includes("drm") ?? false;

const formatFailedReadingIndexDetail = (item: SourceShelfItem) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (isDrmIndexFailure(item)) {
    return sourceFormat && sourceFormat !== "EPUB"
      ? `${sourceFormat} DRM blocked. Import a DRM-free EPUB instead.`
      : "DRM blocked. Import a DRM-free EPUB instead.";
  }
  return sourceFormat && sourceFormat !== "EPUB"
    ? `${sourceFormat} conversion failed. Import a DRM-free EPUB instead.`
    : "This local book couldn't be indexed. Import a valid DRM-free EPUB instead.";
};

const formatFailedReadingIndexLabel = (item: SourceShelfItem) =>
  isDrmIndexFailure(item) ? "DRM blocked" : "Conversion failed";

const formatUnsupportedReadingDetail = (item: SourceShelfItem) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (sourceFormat === "PDF") return "PDF reading is not supported yet.";
  if (sourceFormat) return `${sourceFormat} reading is not supported yet.`;
  return "This local book format is not supported for Reading yet.";
};

const isPdfShelfItem = (item: SourceShelfItem) =>
  item.source_format?.trim().toLowerCase() === "pdf";

const formatIndexedUnitsLabel = (item: SourceShelfItem) => {
  const count = item.indexed_units;
  if (typeof count !== "number" || count <= 0) return null;
  return `${count} ${count === 1 ? "unit" : "units"}`;
};

const formatReadingIndexProgressLabel = (stats: Record<string, unknown>) => {
  const totalItems =
    typeof stats.total_items === "number" ? stats.total_items : null;
  const processedItems =
    typeof stats.processed_items === "number" ? stats.processed_items : null;
  const currentItem =
    stats.current_item && typeof stats.current_item === "object"
      ? (stats.current_item as Record<string, unknown>)
      : null;
  const currentTitle =
    typeof currentItem?.title === "string" && currentItem.title.trim()
      ? currentItem.title.trim()
      : null;

  if (
    typeof processedItems === "number" &&
    typeof totalItems === "number" &&
    totalItems > 0
  ) {
    return `Indexing ${processedItems}/${totalItems}${currentTitle ? ` · ${currentTitle}` : ""}`;
  }
  return currentTitle ? `Indexing · ${currentTitle}` : "Indexing shelf";
};

const sourcesHavePendingReadingIndexes = (
  sourceList: LocalSourceLibrarySource[],
) =>
  sourceList.some(
    (source) =>
      source.source_type === "reading" &&
      source.items.some((item) => isReadingIndexPending(item)),
  );

const getShelfIndexPresentation = (item: SourceShelfItem) => {
  const status = normalizeShelfIndexStatus(item);
  if (!status || status === "indexed") return null;
  if (status === "indexing") {
    return {
      label: "Indexing",
      detail:
        "Generating reading units. This book will be available when indexing finishes.",
      progressLabel: formatIndexedUnitsLabel(item),
      tone: "info",
    };
  }
  if (status === "discovered" || status === "queued") {
    return {
      label: "Queued",
      detail:
        "Waiting for background indexing before reading modes become available.",
      tone: "info",
    };
  }
  if (status === "too_many_units") {
    return {
      label: "Too large",
      detail:
        "Reading is available, but Sentence Study indexing was skipped because this book generated too many reading units. Split it into smaller EPUBs or raise the indexing limit to study it by sentence.",
      progressLabel: formatIndexedUnitsLabel(item),
      tone: "warning",
    };
  }
  if (status === "migration_blocked") {
    return {
      label: "Learning migration",
      detail:
        "Saved reading and review positions are being migrated. Your learning data is preserved; try this book again after indexing finishes.",
      tone: "warning",
    };
  }
  if (status === "failed") {
    return {
      label: formatFailedReadingIndexLabel(item),
      detail: formatFailedReadingIndexDetail(item),
      tone: "warning",
    };
  }
  if (status === "pending_materialization") {
    return {
      label: "Unsupported",
      detail: formatUnsupportedReadingDetail(item),
      tone: "warning",
    };
  }
  return {
    label: "Not ready",
    detail: item.index_error || "This book is not ready for reading modes yet.",
    tone: "muted",
  };
};

const isReadingIndexPending = (item: SourceShelfItem) => {
  const status = normalizeShelfIndexStatus(item);
  return status ? READING_INDEX_PENDING_STATUSES.has(status) : false;
};

const isReadingModeBlockedByIndex = (item: SourceShelfItem, mode: string) => {
  if (mode !== "reading" && mode !== "sentence_study") return false;
  const status = normalizeShelfIndexStatus(item);
  if (status === "too_many_units") return mode === "sentence_study";
  return status ? READING_INDEX_BLOCKING_STATUSES.has(status) : false;
};

const indexBadgeClass = (tone: string) => {
  if (tone === "warning") {
    return "border-status-warning-fg/45 bg-surface-inverse/55 text-text-inverse shadow-card backdrop-blur-xl ring-1 ring-text-inverse/10";
  }
  if (tone === "info") {
    return "border-status-info-fg/40 bg-surface-inverse/55 text-text-inverse shadow-card backdrop-blur-xl ring-1 ring-text-inverse/10";
  }
  return "border-text-inverse/25 bg-surface-inverse/55 text-text-inverse shadow-card backdrop-blur-xl ring-1 ring-text-inverse/10";
};

const getShelfModeIcon = (mode: string) => {
  if (mode === "sentence_study") return Target;
  if (mode === "podcast") return Headphones;
  if (mode.startsWith("audiobook")) return Headphones;
  if (mode === "visual_reading") return Images;
  return BookOpen;
};

const getCollectionIdForShelf = (
  sourceType: LocalSourceLibrarySource["source_type"] | undefined,
): SourceCard["collectionId"] => {
  if (sourceType === "podcast") return "podcast";
  if (sourceType === "audiobook") return "audiobook";
  if (sourceType === "visual-reading") return "visual-reading";
  return "reading";
};

const getSourceTypeForShelf = (
  sourceType: LocalSourceLibrarySource["source_type"] | undefined,
): SourceCard["sourceType"] => {
  if (sourceType === "podcast") return "podcast";
  if (sourceType === "audiobook") return "audiobook";
  if (sourceType === "visual-reading") return "comic";
  return "epub";
};

const formatShelfItemTime = (item: SourceShelfItem) => {
  const value = item.published_at || item.updated_at;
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
  if (source.source_type === "visual-reading" && source.items.length > 0)
    return 1;
  const modes = new Set<string>();
  for (const item of source.items) {
    for (const [mode, capability] of Object.entries(
      item.mode_capabilities ?? {},
    )) {
      if (capability !== "unsupported") modes.add(mode);
    }
  }
  return modes.size;
};

export function SourceSwitcher({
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
        const sourceItemCount = source.item_count ?? source.items.length;
        const Icon = getSourceIcon(source.source_type);
        return (
          <button
            key={source.source_id}
            type="button"
            aria-label={`${formatSourceTypeShortLabel(source.source_type)} shelf, ${formatItemCount(sourceItemCount)}`}
            aria-pressed={active}
            onClick={() => onSelect(source.source_id)}
            className={`inline-flex min-w-[5.5rem] flex-1 items-center justify-center gap-1.5 rounded-full px-2 py-2 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25 sm:gap-2 sm:px-3 sm:text-sm ${
              active
                ? "bg-action-primary-bg text-text-inverse"
                : "text-text-secondary hover:bg-surface-raised hover:text-text-primary"
            }`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate">
              {formatSourceTypeShortLabel(source.source_type)}
            </span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none ${
                active
                  ? "bg-surface-card/18 text-text-inverse"
                  : "bg-surface-canvas text-text-muted"
              }`}
            >
              {formatCompactCount(sourceItemCount)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function LibraryCollectionFilter({
  action,
  activeCollectionKey,
  itemCount,
  onSelect,
  options,
}: {
  action?: ReactNode;
  activeCollectionKey: string | null;
  itemCount: number;
  onSelect: (collectionKey: string | null) => void;
  options: LibraryCollectionOption[];
}) {
  if (options.length === 0 && !action) return null;

  const buttonClass = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25 ${
      active
        ? "bg-action-primary-bg text-text-inverse"
        : "bg-surface-card text-text-secondary hover:bg-surface-raised hover:text-text-primary"
    }`;

  return (
    <div
      className="mb-4 flex flex-wrap gap-2 sm:mb-5"
      role="group"
      aria-label="Library collections"
    >
      <button
        type="button"
        aria-pressed={activeCollectionKey == null}
        onClick={() => onSelect(null)}
        className={buttonClass(activeCollectionKey == null)}
      >
        <span>All collections</span>
        <span aria-hidden="true" className="text-[10px] opacity-70">
          {formatCompactCount(itemCount)}
        </span>
      </button>
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          aria-pressed={activeCollectionKey === option.key}
          onClick={() => onSelect(option.key)}
          className={buttonClass(activeCollectionKey === option.key)}
          title={option.summary ?? option.label}
        >
          <span>{option.label}</span>
          <span aria-hidden="true" className="text-[10px] opacity-70">
            {formatCompactCount(option.count)}
          </span>
        </button>
      ))}
      {action}
    </div>
  );
}

function buildLocalShelfSourceCard({
  activeSourceType,
  item,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  item: SourceShelfItem;
}): SourceCard {
  return {
    id: `local:${item.item_db_id}`,
    sourceType: getSourceTypeForShelf(activeSourceType),
    itemId: item.item_id,
    collectionId: getCollectionIdForShelf(activeSourceType),
    title: item.title,
    subtitle: formatShelfItemTime(item),
    summary: item.summary || "Local library item ready for learning.",
    stat: formatShelfItemTime(item),
    coverGlyph: getShelfBookMonogram(item.title),
    coverTone: getShelfBookAccent(item.title),
    coverImage: resolveListCoverImageUrl(item) || undefined,
  };
}

function buildLocalShelfModes(item: SourceShelfItem): LearningMode[] {
  const entries = Object.entries(item.mode_capabilities ?? {});
  return [...entries]
    .sort((a, b) => {
      const rankDiff =
        getShelfModeCapabilityRank(b[1]) - getShelfModeCapabilityRank(a[1]);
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

export function LocalShelfDetail({
  activeSourceType,
  item,
  onBack,
  onOpen,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  item: SourceShelfItem;
  onBack: () => void;
  onOpen: (item: SourceShelfItem, mode: string) => Promise<void>;
}) {
  const sourceCard = buildLocalShelfSourceCard({ activeSourceType, item });
  const sourceModes = buildLocalShelfModes(item);
  const indexState = getShelfIndexPresentation(item);

  return (
    <main className="relative z-10 mx-auto w-full max-w-5xl px-3 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] pt-4 sm:px-5 sm:pb-20 sm:pt-8 lg:px-10">
      <div className="mb-3 sm:mb-4">
        <BackIconButton label="Back to Library" onClick={onBack} />
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-8">
        <div className="mx-auto w-full max-w-[128px] lg:mx-0 lg:max-w-none">
          <CoverCard
            item={sourceCard}
            imagePriority={sourceCard.coverImage ? "high" : undefined}
          />
        </div>
        <div className="min-w-0">
          <header className="mb-6 sm:mb-8">
            <div className="min-w-0">
              <p className="mb-3 inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-canvas px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                {formatSourceTypeShortLabel(activeSourceType ?? "reading")}
              </p>
              <h1 className="text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-5xl">
                {item.title}
              </h1>
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-text-secondary sm:text-base">
              {sourceCard.summary}
            </p>
          </header>

          {indexState ? (
            <div className="mb-6 rounded-2xl border border-border-default bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft">
              <p className="mb-1 font-semibold text-text-primary">
                {indexState.label}
              </p>
              <p>{indexState.detail}</p>
            </div>
          ) : null}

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
                const blocked = isReadingModeBlockedByIndex(item, mode.id);
                return (
                  <button
                    key={mode.id}
                    type="button"
                    disabled={blocked}
                    onClick={() => {
                      if (!blocked) void onOpen(item, mode.path);
                    }}
                    className="group rounded-2xl border border-border bg-surface-card/95 p-4 text-left shadow-soft backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-action-primary-bg/30 hover:shadow-card disabled:cursor-not-allowed disabled:opacity-55 disabled:hover:translate-y-0 disabled:hover:border-border disabled:hover:shadow-soft"
                  >
                    <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-surface-canvas text-text-primary transition group-hover:bg-action-primary-bg group-hover:text-text-inverse">
                      <ModeIcon className="h-5 w-5" />
                    </div>
                    <p className="mb-1 font-bold text-text-primary">
                      {mode.title}
                    </p>
                    <p className="text-sm text-text-muted">
                      {mode.description}
                    </p>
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

export function LocalShelfGrid({
  activeSourceType,
  items,
  onSelectItem,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  items: SourceShelfItem[];
  onSelectItem: (item: SourceShelfItem) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] lg:gap-4">
      {items.map((item, index) => {
        const coverImageUrl = resolveListCoverImageUrl(item);
        const indexState = getShelfIndexPresentation(item);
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
              {indexState ? (
                <span
                  aria-label={`Index status: ${indexState.label}`}
                  className={`absolute right-2 top-2 inline-flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold leading-tight ${indexBadgeClass(
                    indexState.tone,
                  )}`}
                >
                  <span>{indexState.label}</span>
                  {indexState.progressLabel ? (
                    <span className="text-[10px] font-semibold text-text-inverse/80">
                      {indexState.progressLabel}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>

            <div className="mt-2 flex flex-1 flex-col gap-1 sm:mt-3">
              <h3 className="line-clamp-2 min-h-10 text-sm font-semibold leading-5 text-text-primary [overflow-wrap:anywhere]">
                {item.title}
              </h3>
              <p className="text-xs text-text-muted">
                {formatShelfItemTime(item)}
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
  const [searchParams, setSearchParams] = useSearchParams();
  const [sources, setSources] = useState<LocalSourceLibrarySource[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(() =>
    getSearchParamValue(searchParams, "source_id"),
  );
  const [activeLibraryCollectionKey, setActiveLibraryCollectionKey] = useState<
    string | null
  >(() => getSearchParamValue(searchParams, "collection"));
  const [loadedLibraryCollectionKey, setLoadedLibraryCollectionKey] = useState<
    string | null
  >(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [shelfSearchQuery, setShelfSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMoreShelf, setLoadingMoreShelf] = useState(false);
  const [refreshingShelf, setRefreshingShelf] = useState(false);
  const [shelfIndexingActive, setShelfIndexingActive] = useState(false);
  const [readingIndexProgressLabel, setReadingIndexProgressLabel] = useState<
    string | null
  >(null);
  const [message, setMessage] = useState<string | null>(null);
  const [collectionConfirmation, setCollectionConfirmation] = useState<
    string | null
  >(null);
  const indexPollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const shelfPageRequestInFlightRef = useRef(false);
  const lastReadingIndexGenerationRef = useRef<number | null>(null);
  const hasPendingReadingIndexesRef = useRef(false);
  const shelfIndexingActiveRef = useRef(false);
  const lastReadingIndexStatusActiveRef = useRef(false);
  const lastPendingIdleReloadGenerationRef = useRef<number | null>(null);

  const clearIndexPollTimeout = useCallback(() => {
    if (indexPollTimeoutRef.current) {
      clearTimeout(indexPollTimeoutRef.current);
      indexPollTimeoutRef.current = null;
    }
  }, []);

  const setShelfIndexingActiveValue = useCallback((active: boolean) => {
    if (shelfIndexingActiveRef.current === active) return;
    shelfIndexingActiveRef.current = active;
    setShelfIndexingActive(active);
  }, []);

  const updateLibrarySearchParams = useCallback(
    (sourceId: string | null, collectionKey: string | null) => {
      const nextParams = new URLSearchParams();
      if (sourceId) nextParams.set("source_id", sourceId);
      if (collectionKey) nextParams.set("collection", collectionKey);
      setSearchParams(nextParams, { replace: true });
    },
    [setSearchParams],
  );

  const loadData = useCallback(
    async (options?: { showLoading?: boolean }) => {
      const showLoading = options?.showLoading !== false;
      if (showLoading) setLoading(true);
      setMessage(null);
      try {
        const library = await sourceLibraryAdapter.getLocalSourceLibrary({
          itemsLimit: 0,
        });
        const nextSources = Array.isArray(library.sources)
          ? library.sources.filter(isBuiltinLocalSource).map((source) => ({
              ...source,
              items: source.items,
            }))
          : [];
        const nextHasPendingReadingIndexes =
          sourcesHavePendingReadingIndexes(nextSources);
        hasPendingReadingIndexesRef.current = nextHasPendingReadingIndexes;
        if (nextHasPendingReadingIndexes) {
          setShelfIndexingActiveValue(true);
          setReadingIndexProgressLabel(
            (current) => current ?? "Indexing shelf",
          );
        }
        setSources(nextSources);
        setLoadedLibraryCollectionKey(null);
        setActiveSourceId((current) =>
          current && nextSources.some((source) => source.source_id === current)
            ? current
            : (nextSources[0]?.source_id ?? null),
        );
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            title: "Sources unavailable",
            message: "We couldn't load your sources. Try again.",
          },
          { operation: "source_library.load" },
        );
        setMessage(feedback.message);
      } finally {
        if (showLoading) setLoading(false);
      }
    },
    [setShelfIndexingActiveValue],
  );

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadSourcePage = useCallback(
    async ({
      collectionKey,
      offset,
      replace,
      sourceId,
    }: {
      collectionKey: string | null;
      offset: number;
      replace: boolean;
      sourceId: string;
    }) => {
      if (shelfPageRequestInFlightRef.current) return;
      shelfPageRequestInFlightRef.current = true;
      setLoadingMoreShelf(true);
      setMessage(null);
      try {
        const library = await sourceLibraryAdapter.getLocalSourceLibrary({
          collectionKey,
          itemsLimit: LOCAL_LIBRARY_PAGE_SIZE,
          itemsOffset: offset,
          sourceId,
        });
        const nextSource = Array.isArray(library.sources)
          ? library.sources.find((source) => source.source_id === sourceId)
          : null;
        if (!nextSource || !isBuiltinLocalSource(nextSource)) return;
        const nextSourceItems = nextSource.items;
        setSources((current) => {
          const nextSources = current.map((source) => {
            if (source.source_id !== sourceId) return source;
            return {
              ...source,
              ...nextSource,
              item_count:
                collectionKey == null
                  ? nextSource.item_count
                  : (source.item_count ?? nextSource.item_count),
              items: replace
                ? nextSourceItems
                : mergeLocalSourceItems(source.items, nextSourceItems),
            };
          });
          return nextSources.some((source) => source.source_id === sourceId)
            ? nextSources
            : [...nextSources, { ...nextSource, items: nextSourceItems }];
        });
        if (replace) {
          setLoadedLibraryCollectionKey(collectionKey);
        }
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            title: "Shelf items unavailable",
            message: "We couldn't load more shelf items. Try again.",
          },
          { operation: "source_library.page.load" },
        );
        setMessage(feedback.message);
      } finally {
        shelfPageRequestInFlightRef.current = false;
        setLoadingMoreShelf(false);
      }
    },
    [],
  );

  useEffect(() => clearIndexPollTimeout, [clearIndexPollTimeout]);

  const activeSource = useMemo(
    () => sources.find((source) => source.source_id === activeSourceId) ?? null,
    [activeSourceId, sources],
  );
  const libraryCollectionOptions = useMemo<LibraryCollectionOption[]>(() => {
    return (activeSource?.library_collections ?? [])
      .filter((collection) => collection.item_count > 0)
      .sort(
        (left, right) =>
          Number(left.collection_key === "system:unclassified") -
          Number(right.collection_key === "system:unclassified"),
      )
      .map((collection) => ({
        count: collection.item_count,
        key: collection.collection_key,
        label: collection.title,
        matchRules: collection.match_rules,
        summary: collection.summary,
      }));
  }, [activeSource]);
  const activeCollection = activeLibraryCollectionKey
    ? (libraryCollectionOptions.find(
        (option) => option.key === activeLibraryCollectionKey,
      ) ?? null)
    : null;
  const collectionFilteredItems = useMemo(() => {
    const items = activeSource?.items ?? [];
    return activeCollection
      ? items.filter((item) =>
          libraryCollectionMatchesItem(item, activeCollection),
        )
      : items;
  }, [activeCollection, activeSource]);
  const shelfSearch = useSourceShelfSearch({
    collectionKey: activeLibraryCollectionKey,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
    query: shelfSearchQuery,
    search: sourceLibraryAdapter.getLocalSourceLibrary,
    sourceId: activeSourceId,
  });
  const filteredItems = shelfSearch.data.isActive
    ? shelfSearch.data.items
    : collectionFilteredItems;
  const activeItemCount = activeCollection
    ? activeCollection.count
    : (activeSource?.item_count ?? collectionFilteredItems.length);
  const activeModeCount = useMemo(
    () => countAvailableModes(activeSource),
    [activeSource],
  );
  const aiOrganizerSource =
    activeSource?.source_id === BUILTIN_LOCAL_READING_SOURCE_ID &&
    activeSource.source_type === "reading" &&
    (activeSource.item_count ?? activeSource.items.length) > 0
      ? activeSource
      : null;
  const selectedItem = useMemo(
    () =>
      selectedItemId == null
        ? null
        : (filteredItems.find((item) => item.item_db_id === selectedItemId) ??
          null),
    [filteredItems, selectedItemId],
  );
  useDetailedActivitySource({
    ownerId: "web:source-library",
    domain: "library",
    activity: "browsing",
    title: "Source library",
    data: {
      loading,
      sourceId: activeSource?.source_id,
      sourceTitle: activeSource?.title,
      sourceType: activeSource?.source_type,
      collectionKey: activeCollection?.key,
      collectionTitle: activeCollection?.label,
      query: shelfSearchQuery.trim() || undefined,
      visibleResultCount: filteredItems.length,
      totalItemCount: activeItemCount,
      visibleItems: filteredItems.slice(0, 12).map((item) => ({
        id: item.item_id,
        title: item.title,
        type: item.item_type,
      })),
      selectedItem: selectedItem
        ? {
            id: selectedItem.item_id,
            title: selectedItem.title,
            type: selectedItem.item_type,
          }
        : undefined,
    },
  });
  useEffect(() => {
    if (shelfSearch.data.error) {
      const feedback = resolveWebActionFailure(
        shelfSearch.data.error,
        {
          title: "Search unavailable",
          message: "We couldn't search your shelf. Try again.",
        },
        { operation: "source_library.search" },
      );
      setMessage(feedback.message);
    }
  }, [shelfSearch.data.error]);
  useEffect(() => {
    if (!activeSource) return;
    if (
      activeLibraryCollectionKey &&
      !libraryCollectionOptions.some(
        (option) => option.key === activeLibraryCollectionKey,
      )
    ) {
      setActiveLibraryCollectionKey(null);
      updateLibrarySearchParams(activeSourceId, null);
    }
  }, [
    activeLibraryCollectionKey,
    activeSource,
    activeSourceId,
    libraryCollectionOptions,
    updateLibrarySearchParams,
  ]);

  useEffect(() => {
    if (selectedItemId != null && !selectedItem) {
      setSelectedItemId(null);
    }
  }, [selectedItem, selectedItemId]);

  const handleSelectSource = useCallback(
    (sourceId: string) => {
      setActiveSourceId(sourceId);
      setActiveLibraryCollectionKey(null);
      setLoadedLibraryCollectionKey(null);
      setSelectedItemId(null);
      setShelfSearchQuery("");
      setCollectionConfirmation(null);
      updateLibrarySearchParams(sourceId, null);
    },
    [updateLibrarySearchParams],
  );

  const handleSelectLibraryCollection = useCallback(
    (collectionKey: string | null) => {
      const nextCollection = collectionKey
        ? (libraryCollectionOptions.find(
            (option) => option.key === collectionKey,
          ) ?? null)
        : null;
      const loadedCollectionCount = nextCollection
        ? (activeSource?.items.filter((item) =>
            libraryCollectionMatchesItem(item, nextCollection),
          ).length ?? 0)
        : (activeSource?.items.length ?? 0);
      const shouldReloadPage =
        collectionKey == null
          ? loadedLibraryCollectionKey != null
          : Boolean(
              activeSource?.has_more_items ||
              (nextCollection && loadedCollectionCount < nextCollection.count),
            );
      setActiveLibraryCollectionKey(collectionKey);
      setSelectedItemId(null);
      updateLibrarySearchParams(activeSourceId, collectionKey);
      if (activeSourceId && shouldReloadPage) {
        void loadSourcePage({
          collectionKey,
          offset: 0,
          replace: true,
          sourceId: activeSourceId,
        });
      }
    },
    [
      activeLibraryCollectionKey,
      activeSource,
      activeSourceId,
      libraryCollectionOptions,
      loadedLibraryCollectionKey,
      loadSourcePage,
      updateLibrarySearchParams,
    ],
  );

  const handleLoadMoreShelfItems = useCallback(() => {
    if (shelfSearch.data.isActive) {
      void shelfSearch.actions.loadMore();
      return;
    }
    if (
      !activeSourceId ||
      !activeSource ||
      loadingMoreShelf ||
      !activeSource.has_more_items
    )
      return;
    void loadSourcePage({
      collectionKey: activeLibraryCollectionKey,
      offset: activeSource.items.length,
      replace: false,
      sourceId: activeSourceId,
    });
  }, [
    activeLibraryCollectionKey,
    activeSource,
    activeSourceId,
    loadingMoreShelf,
    loadSourcePage,
    shelfSearch.actions,
    shelfSearch.data.isActive,
  ]);

  useEffect(() => {
    if (shelfSearch.data.isActive) return;
    if (
      !activeSourceId ||
      !activeSource ||
      activeSource.items.length > 0 ||
      loadingMoreShelf
    )
      return;
    if (!activeSource.has_more_items && (activeSource.item_count ?? 0) <= 0)
      return;
    void loadSourcePage({
      collectionKey: activeLibraryCollectionKey,
      offset: 0,
      replace: true,
      sourceId: activeSourceId,
    });
  }, [
    activeLibraryCollectionKey,
    activeSource,
    activeSourceId,
    loadingMoreShelf,
    loadSourcePage,
    shelfSearch.data.isActive,
  ]);

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    const hasMoreItems = shelfSearch.data.isActive
      ? shelfSearch.data.hasMoreItems
      : activeSource?.has_more_items;
    const isLoadingMore = shelfSearch.data.isActive
      ? shelfSearch.data.isLoadingMore
      : loadingMoreShelf;
    if (!sentinel || !hasMoreItems || isLoadingMore) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          handleLoadMoreShelfItems();
        }
      },
      { root: null, rootMargin: "560px 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    activeSource?.has_more_items,
    handleLoadMoreShelfItems,
    loadingMoreShelf,
    shelfSearch.data.hasMoreItems,
    shelfSearch.data.isActive,
    shelfSearch.data.isLoadingMore,
  ]);

  useEffect(() => {
    clearIndexPollTimeout();
    let cancelled = false;

    const scheduleNextPoll = (delayMs: number) => {
      indexPollTimeoutRef.current = setTimeout(() => {
        void pollIndexStatus();
      }, delayMs);
    };

    const pollIndexStatus = async () => {
      let shouldPollActively =
        hasPendingReadingIndexesRef.current || shelfIndexingActiveRef.current;
      try {
        const status = await sourceLibraryAdapter.getContentIndexStatus({
          scope: "reading",
        });
        if (cancelled) return;

        const isRunning = status.status === "running";
        const statusActive = isRunning || status.rerun_requested;
        const generation =
          typeof status.generation === "number" ? status.generation : null;
        const generationKey = generation ?? -1;
        const generationChanged =
          generation !== null &&
          lastReadingIndexGenerationRef.current !== null &&
          generation !== lastReadingIndexGenerationRef.current;
        if (generation !== null) {
          lastReadingIndexGenerationRef.current = generation;
        }
        if (statusActive) {
          lastPendingIdleReloadGenerationRef.current = null;
          setShelfIndexingActiveValue(true);
          setReadingIndexProgressLabel(
            isRunning
              ? formatReadingIndexProgressLabel(status.stats ?? {})
              : "Indexing shelf",
          );
        }

        const shouldReloadForActiveStart =
          statusActive &&
          !lastReadingIndexStatusActiveRef.current &&
          !hasPendingReadingIndexesRef.current;
        const shouldReloadForActiveFinish =
          !statusActive && lastReadingIndexStatusActiveRef.current;
        const shouldReloadForPendingIdle =
          !statusActive &&
          hasPendingReadingIndexesRef.current &&
          lastPendingIdleReloadGenerationRef.current !== generationKey;

        if (
          generationChanged ||
          shouldReloadForActiveStart ||
          shouldReloadForActiveFinish ||
          shouldReloadForPendingIdle
        ) {
          await loadData({ showLoading: false });
          if (cancelled) return;
          if (!statusActive && hasPendingReadingIndexesRef.current) {
            lastPendingIdleReloadGenerationRef.current = generationKey;
          }
        }

        if (!statusActive && !hasPendingReadingIndexesRef.current) {
          setShelfIndexingActiveValue(false);
          setReadingIndexProgressLabel(null);
        } else if (!statusActive) {
          setShelfIndexingActiveValue(true);
          setReadingIndexProgressLabel(
            (current) => current ?? "Indexing shelf",
          );
        }
        shouldPollActively =
          statusActive ||
          hasPendingReadingIndexesRef.current ||
          shelfIndexingActiveRef.current;
        lastReadingIndexStatusActiveRef.current = statusActive;
      } catch {
        if (cancelled) return;

        if (
          hasPendingReadingIndexesRef.current ||
          shelfIndexingActiveRef.current
        ) {
          setShelfIndexingActiveValue(true);
          setReadingIndexProgressLabel(
            (current) => current ?? "Indexing shelf",
          );
        }
        shouldPollActively =
          hasPendingReadingIndexesRef.current || shelfIndexingActiveRef.current;
      }

      if (!cancelled) {
        scheduleNextPoll(
          shouldPollActively
            ? READING_INDEX_ACTIVE_POLL_MS
            : READING_INDEX_IDLE_POLL_MS,
        );
      }
    };

    scheduleNextPoll(READING_INDEX_ACTIVE_POLL_MS);
    return () => {
      cancelled = true;
      clearIndexPollTimeout();
    };
  }, [clearIndexPollTimeout, loadData, setShelfIndexingActiveValue]);

  const handleRefreshShelf = useCallback(async () => {
    setMessage(null);
    setCollectionConfirmation(null);
    setShelfIndexingActiveValue(true);
    setReadingIndexProgressLabel("Indexing shelf");
    setRefreshingShelf(true);
    try {
      await sourceLibraryAdapter.refreshContentIndex({
        scope: "reading",
        wait: false,
      });
      await loadData({ showLoading: false });
    } catch (error) {
      setShelfIndexingActiveValue(false);
      setReadingIndexProgressLabel(null);
      const feedback = resolveWebActionFailure(
        error,
        {
          title: "Shelf not refreshed",
          message:
            "We couldn't refresh your shelf. Your existing items are still available.",
        },
        { operation: "source_library.refresh" },
      );
      setMessage(feedback.message);
    } finally {
      setRefreshingShelf(false);
    }
  }, [loadData, setShelfIndexingActiveValue]);

  const handleLibraryCollectionsApplied = useCallback(
    async (successMessage: string) => {
      setActiveLibraryCollectionKey(null);
      setLoadedLibraryCollectionKey(null);
      setSelectedItemId(null);
      setShelfSearchQuery("");
      setMessage(null);
      updateLibrarySearchParams(activeSourceId, null);
      await loadData({ showLoading: false });
      setCollectionConfirmation(successMessage);
    },
    [activeSourceId, loadData, updateLibrarySearchParams],
  );

  const handleSelectItem = useCallback(
    (item: SourceShelfItem) => {
      if (activeSource?.source_type === "visual-reading") {
        libraryActivity.itemOpened({
          sourceId: "web:source-library",
          resource: {
            type: "comic",
            id: item.item_id,
            title: item.title,
          },
          librarySource: {
            id: activeSource.source_id,
            title: activeSource.title,
            type: activeSource.source_type,
          },
          mode: "comic",
        });
        navigate(`/comic/${encodeURIComponent(item.item_id)}`);
        return;
      }
      setSelectedItemId(item.item_db_id);
    },
    [activeSource, navigate],
  );

  const handleOpen = useCallback(
    async (item: SourceShelfItem, mode: string) => {
      if (mode === "reading" && isPdfShelfItem(item)) {
        libraryActivity.itemOpened({
          sourceId: "web:source-library",
          resource: { type: "pdf", id: item.item_id, title: item.title },
          librarySource: {
            id: activeSource?.source_id,
            title: activeSource?.title,
            type: activeSource?.source_type,
          },
          mode,
        });
        navigate(`/pdf/${encodeURIComponent(item.item_id)}`);
        return;
      }
      try {
        const data = await sourceLibraryAdapter.openItem(item.item_db_id, mode);
        const query = new URLSearchParams(data.query ?? {}).toString();
        libraryActivity.itemOpened({
          sourceId: "web:source-library",
          resource: {
            type: item.item_type || "library_item",
            id: item.item_id,
            title: item.title,
          },
          librarySource: {
            id: activeSource?.source_id,
            title: activeSource?.title,
            type: activeSource?.source_type,
          },
          mode,
        });
        navigate(query ? `${data.path}?${query}` : data.path);
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            title: "Learning mode unavailable",
            message:
              "We couldn't open this learning mode. Try another mode or try again.",
          },
          { operation: "source_library.item.open" },
        );
        setMessage(feedback.message);
      }
    },
    [activeSource, navigate],
  );

  const shelfIndexingActionLabel = shelfIndexingActive
    ? readingIndexProgressLabel || "Indexing shelf"
    : null;
  const shelfActionLabel = refreshingShelf
    ? "Refreshing..."
    : shelfIndexingActionLabel || "Refresh Shelf";
  const shelfActionAriaLabel = refreshingShelf
    ? "Refreshing shelf"
    : shelfIndexingActionLabel || "Refresh shelf";
  const shelfActionBusy = loading || refreshingShelf || shelfIndexingActive;
  const shelfSearchNoun = formatShelfSearchNoun(activeSource?.source_type);
  const hasShelfSearchQuery = shelfSearchQuery.trim().length > 0;
  const loadingInitialShelfSearch = shelfSearch.data.isInitialLoading;
  const loadingMoreDisplayedItems = shelfSearch.data.isActive
    ? shelfSearch.data.isLoadingMore
    : loadingMoreShelf;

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
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  aria-label={shelfActionAriaLabel}
                  onClick={() => void handleRefreshShelf()}
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-action-primary-bg/40 bg-action-primary-bg text-text-inverse shadow-accent transition-colors hover:bg-action-primary-bg/90 disabled:cursor-not-allowed disabled:opacity-70 sm:h-10 sm:w-auto sm:max-w-[18rem] sm:gap-2 sm:px-4 sm:text-sm sm:font-semibold"
                  disabled={shelfActionBusy}
                >
                  <span
                    className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center"
                    aria-hidden="true"
                  >
                    <RefreshCw
                      className={`absolute inset-0 h-4 w-4 transition-opacity ${
                        shelfActionBusy ? "opacity-0" : "opacity-100"
                      }`}
                    />
                    <RefreshCw
                      data-testid="shelf-refresh-spinner"
                      className={`absolute inset-0 h-4 w-4 animate-spin transition-opacity ${
                        shelfActionBusy ? "opacity-100" : "opacity-0"
                      }`}
                    />
                  </span>
                  <span className="hidden min-w-0 truncate sm:block">
                    {shelfActionLabel}
                  </span>
                </button>
              </div>
            </header>

            {collectionConfirmation || message ? (
              <div
                className="mb-4 flex items-start gap-3 rounded-lg border border-border bg-surface-card px-4 py-3 text-sm text-text-muted shadow-soft"
                role={message ? "alert" : "status"}
              >
                <span className="min-w-0 flex-1">
                  {message ?? collectionConfirmation}
                </span>
                {message && sources.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => void loadData()}
                    className="shrink-0 font-semibold text-action-primary-bg hover:underline"
                  >
                    Try again
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setMessage(null);
                    setCollectionConfirmation(null);
                  }}
                  className="shrink-0 text-text-muted hover:text-text-primary"
                  aria-label="Dismiss message"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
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
                <section
                  className="mb-4 sm:mb-5"
                  aria-labelledby="source-shelf-heading"
                >
                  <h2 id="source-shelf-heading" className="sr-only">
                    Shelves
                  </h2>
                  <SourceSwitcher
                    activeSourceId={activeSourceId}
                    sources={sources}
                    onSelect={handleSelectSource}
                  />
                  {activeSource ? (
                    <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <p className="flex min-w-0 items-center gap-2 text-xs text-text-muted">
                        <span className="truncate font-semibold text-text-secondary">
                          {activeSource.title}
                        </span>
                        <span
                          className="h-1 w-1 shrink-0 rounded-full bg-border-default"
                          aria-hidden="true"
                        />
                        <span className="shrink-0">
                          {formatItemCount(activeItemCount)}
                        </span>
                        <span
                          className="h-1 w-1 shrink-0 rounded-full bg-border-default"
                          aria-hidden="true"
                        />
                        <span className="shrink-0">
                          {activeModeCount}{" "}
                          {activeModeCount === 1 ? "mode" : "modes"}
                        </span>
                      </p>
                      <label className="group flex h-10 w-full items-center gap-2.5 rounded-full border border-border-default bg-surface-card px-3 transition-colors focus-within:border-action-primary-bg/45 focus-within:ring-2 focus-within:ring-action-primary-bg/10 sm:h-9 sm:w-72 sm:shrink-0 lg:w-80">
                        <Search
                          className="h-4 w-4 shrink-0 text-text-muted transition-colors group-focus-within:text-action-primary-bg"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          aria-label={`Search ${shelfSearchNoun}`}
                          value={shelfSearchQuery}
                          onChange={(event) =>
                            setShelfSearchQuery(event.target.value)
                          }
                          placeholder={`Search ${shelfSearchNoun}...`}
                          className="no-native-search-cancel h-full min-w-0 flex-1 appearance-none bg-transparent text-sm text-text-primary outline-none placeholder:text-text-muted"
                        />
                        {hasShelfSearchQuery ? (
                          <button
                            type="button"
                            aria-label="Clear library search"
                            title="Clear search"
                            onClick={() => setShelfSearchQuery("")}
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        ) : null}
                      </label>
                    </div>
                  ) : null}
                </section>

                <LibraryCollectionFilter
                  action={
                    aiOrganizerSource ? (
                      <LibraryCollectionOrganizer
                        source={aiOrganizerSource}
                        onApplied={handleLibraryCollectionsApplied}
                      />
                    ) : undefined
                  }
                  activeCollectionKey={activeLibraryCollectionKey}
                  itemCount={
                    activeSource?.item_count ?? activeSource?.items.length ?? 0
                  }
                  onSelect={handleSelectLibraryCollection}
                  options={libraryCollectionOptions}
                />

                {activeSource ? (
                  <section aria-label={`${activeSource.title} shelf items`}>
                    {!loadingInitialShelfSearch && filteredItems.length > 0 ? (
                      <LocalShelfGrid
                        activeSourceType={activeSource.source_type}
                        items={filteredItems}
                        onSelectItem={handleSelectItem}
                      />
                    ) : null}
                    {loadingInitialShelfSearch ? (
                      <div
                        className="flex min-h-32 items-center justify-center rounded-2xl border border-border-default bg-surface-card/85 text-sm text-text-muted shadow-soft"
                        role="status"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Loader2
                            className="h-4 w-4 animate-spin"
                            aria-hidden="true"
                          />
                          Searching full library...
                        </span>
                      </div>
                    ) : null}
                    <div
                      ref={loadMoreSentinelRef}
                      className="h-8"
                      aria-hidden="true"
                    />
                    {loadingMoreDisplayedItems ? (
                      <div
                        className="mt-2 flex justify-center text-sm text-text-muted"
                        role="status"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Loader2
                            className="h-4 w-4 animate-spin"
                            aria-hidden="true"
                          />
                          {shelfSearch.data.isActive
                            ? "Loading more matches..."
                            : "Loading shelf items..."}
                        </span>
                      </div>
                    ) : null}
                    {!loadingInitialShelfSearch &&
                    !loadingMoreDisplayedItems &&
                    filteredItems.length === 0 ? (
                      <div
                        className="rounded-2xl border border-dashed border-border-default bg-surface-card/85 p-6 text-sm text-text-muted shadow-soft"
                        role="status"
                      >
                        {hasShelfSearchQuery ? (
                          <>
                            <p className="font-semibold text-text-primary">
                              No matching {shelfSearchNoun}
                            </p>
                            <p className="mt-1">
                              Try another title, format, or folder name.
                            </p>
                            <button
                              type="button"
                              onClick={() => setShelfSearchQuery("")}
                              className="mt-4 inline-flex rounded-full border border-border-default bg-surface-raised px-3 py-1.5 text-xs font-semibold text-text-primary transition-colors hover:border-action-primary-bg/35 hover:bg-surface-card"
                            >
                              Show all items
                            </button>
                          </>
                        ) : (
                          "No items in this source shelf yet."
                        )}
                      </div>
                    ) : null}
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
                  Import local text or add content under the configured local
                  library folders, then refresh the shelf.
                </p>
              </div>
            )}
          </main>
        )}
      </div>
    </div>
  );
}
