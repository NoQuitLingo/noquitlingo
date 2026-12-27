import CachedImage from "../components/CachedImage";
import {
  message as describeMessage,
  type I18nRuntime,
  type LocaleFormatter,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAnalyticsStoppingPoint } from "../telemetry/useActiveLearning";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
  RefreshCw,
  SearchX,
  Trash2,
  X,
} from "lucide-react";
import {
  authService,
  type LocalSourceLibrarySource,
  type SourceShelfItem,
} from "@noquitlingo/api";
import {
  assertReadRefreshSucceeded,
  buildLibraryCatalogCollectionOptions,
  supportsLibraryCollectionOrganizer,
  getActionFailureFeedback,
  type LibraryCatalogCollectionOption,
  useContentUploadShelfRefresh,
  useLibraryEntryRemoval,
  useSourceLibraryReadModel,
  useSourceShelfSearch,
  type SourceShelfSearchRequest,
} from "@noquitlingo/shared";
import {
  getLocalDataRuntime,
  libraryPageLocalResource,
} from "@noquitlingo/shared/local-data";
import { CacheReadError } from "@noquitlingo/shared/client-cache";
import { authFetch } from "../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../lib/webClientCache";

import { LibraryCollectionFilter } from "../components/library/LibraryCollectionFilter";
import { LibraryCoverMenu } from "../components/library/LibraryCoverMenu";
import { LibraryEntryRemovalDialog } from "../components/library/LibraryEntryRemovalDialog";
import { LibraryHubEmptyState } from "../components/library/LibraryHubEmptyState";
import {
  LibraryHubContent,
  LibraryHubSearchInput,
  LibraryHubToolbar,
} from "../components/library/LibraryHubShell";
import { libraryPortraitGridClass } from "../components/library/libraryHubStyles";
import "../components/ui/navigationEntrance.css";
import { BackIconButton } from "../components/ui";
import { ForwardChevronIcon } from "../components/ui/DirectionalIcons";
import { CoverRevealPlaceholder } from "../components/ui/CoverRevealPlaceholder";
import { SentenceStudyIcon } from "../components/ui/SentenceStudyIcon";
import { useToast } from "../components/ui/Toast";
import { resolveListCoverImageUrl } from "../utils/coverResource";
import { sourceLibraryAdapter } from "../utils/sourceLibraryAdapter";
import { CoverCard } from "./navDashboard/coverCard";
import type { LearningMode, SourceCard } from "./navDashboard/types";
import { LibraryCollectionOrganizer } from "./sourceLibrary/LibraryCollectionOrganizer";
import {
  BOOKS_LIBRARY_SOURCE_ID,
  LOCAL_LIBRARY_PAGE_SIZE,
} from "./sourceLibrary/booksLibraryQuery";
import "./sourceLibrary/sourceShelfEntrance.css";
import { SourceShelfSkeleton } from "./sourceLibrary/SourceShelfSkeleton";
import { useDetailedActivitySource } from "../currentActivity/useDetailedActivitySource";
import { libraryActivity } from "@noquitlingo/shared/current-activity";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";
import {
  useWebContentUploads,
  WebContentUploadPickerButton,
} from "../features/content-upload/ContentUploadExperience";

type SourceLibraryLocalization = {
  t: I18nRuntime["t"];
  formatter: LocaleFormatter;
};

const formatItemCount = (
  count: number,
  { formatter, t }: SourceLibraryLocalization,
) =>
  t("sources:library.itemCount", {
    count,
    formattedCount: formatter.formatNumber(count),
  });

const getSearchParamValue = (params: URLSearchParams, key: string) => {
  const value = params.get(key)?.trim();
  return value || null;
};

const formatShelfSearchNoun = (
  sourceType: LocalSourceLibrarySource["source_type"] | undefined,
  t: I18nRuntime["t"],
) => {
  if (sourceType === "visual-reading") {
    return t("sources:library.searchNouns.visualReading");
  }
  if (sourceType === "audiobook") {
    return t("sources:library.searchNouns.audiobook");
  }
  if (sourceType === "podcast") {
    return t("sources:library.searchNouns.podcast");
  }
  return t("sources:library.searchNouns.reading");
};

const libraryCollectionMatchesItem = (
  item: SourceShelfItem,
  option: LibraryCatalogCollectionOption,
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

const getShelfModeCopy = (mode: string, t: I18nRuntime["t"]) => {
  if (mode === "reading") {
    return {
      title: t("sources:library.modes.reading.title"),
      description: t("sources:library.modes.reading.description"),
    };
  }
  if (mode === "podcast") {
    return {
      title: t("sources:library.modes.podcast.title"),
      description: t("sources:library.modes.podcast.description"),
    };
  }
  if (mode === "sentence_study") {
    return {
      title: t("sources:library.modes.sentenceStudy.title"),
      description: t("sources:library.modes.sentenceStudy.description"),
    };
  }
  if (mode === "visual_reading") {
    return {
      title: t("sources:library.modes.visualReading.title"),
      description: t("sources:library.modes.visualReading.description"),
    };
  }
  if (mode === "audiobook_casual") {
    return {
      title: t("sources:library.modes.audiobookCasual.title"),
      description: t("sources:library.modes.audiobookCasual.description"),
    };
  }
  if (mode === "audiobook_timeline") {
    return {
      title: t("sources:library.modes.audiobookTimeline.title"),
      description: t("sources:library.modes.audiobookTimeline.description"),
    };
  }
  return {
    title: t("sources:library.modes.other.title"),
    description: t("sources:library.modes.other.description"),
  };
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

const formatFailedReadingIndexDetail = (
  item: SourceShelfItem,
  t: I18nRuntime["t"],
) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (isDrmIndexFailure(item)) {
    return t("sources:library.index.drmBlockedDetail");
  }
  return sourceFormat && sourceFormat !== "EPUB"
    ? t("sources:library.index.formatConversionFailedDetail", {
        format: sourceFormat,
      })
    : t("sources:library.index.conversionFailedDetail");
};

const formatFailedReadingIndexLabel = (
  item: SourceShelfItem,
  t: I18nRuntime["t"],
) =>
  isDrmIndexFailure(item)
    ? t("sources:library.index.drmBlocked")
    : t("sources:library.index.conversionFailed");

const formatUnsupportedReadingDetail = (
  item: SourceShelfItem,
  t: I18nRuntime["t"],
) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (sourceFormat === "PDF") {
    return t("sources:library.index.pdfUnsupportedDetail");
  }
  if (sourceFormat) {
    return t("sources:library.index.formatUnsupportedDetail", {
      format: sourceFormat,
    });
  }
  return t("sources:library.index.unsupportedDetail");
};

const isPdfShelfItem = (item: SourceShelfItem) =>
  item.source_format?.trim().toLowerCase() === "pdf";

const formatIndexedUnitsLabel = (
  item: SourceShelfItem,
  { formatter, t }: SourceLibraryLocalization,
) => {
  const count = item.indexed_units;
  if (typeof count !== "number" || count <= 0) return null;
  return t("sources:library.unitCount", {
    count,
    formattedCount: formatter.formatNumber(count),
  });
};

const formatReadingIndexProgressLabel = (
  stats: Record<string, unknown>,
  { formatter, t }: SourceLibraryLocalization,
) => {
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
    const values = {
      processed: formatter.formatNumber(processedItems),
      total: formatter.formatNumber(totalItems),
    };
    return currentTitle
      ? t("sources:library.index.indexingProgressCurrent", {
          ...values,
          title: currentTitle,
        })
      : t("sources:library.index.indexingProgress", values);
  }
  return currentTitle
    ? t("sources:library.index.indexingCurrent", { title: currentTitle })
    : t("sources:library.index.indexingShelf");
};

const sourcesHavePendingReadingIndexes = (
  sourceList: LocalSourceLibrarySource[],
) =>
  sourceList.some(
    (source) =>
      source.source_type === "reading" &&
      source.items.some((item) => isReadingIndexPending(item)),
  );

const getShelfIndexPresentation = (
  item: SourceShelfItem,
  localization: SourceLibraryLocalization,
) => {
  const { t } = localization;
  const status = normalizeShelfIndexStatus(item);
  if (!status || status === "indexed") return null;
  if (status === "indexing") {
    return {
      label: t("sources:library.index.indexing"),
      detail: t("sources:library.index.indexingDetail"),
      progressLabel: formatIndexedUnitsLabel(item, localization),
      tone: "info",
    };
  }
  if (status === "discovered" || status === "queued") {
    return {
      label: t("sources:library.index.queued"),
      detail: t("sources:library.index.queuedDetail"),
      tone: "info",
    };
  }
  if (status === "too_many_units") {
    return {
      label: t("sources:library.index.tooLarge"),
      detail: t("sources:library.index.tooLargeDetail"),
      progressLabel: formatIndexedUnitsLabel(item, localization),
      tone: "warning",
    };
  }
  if (status === "migration_blocked") {
    return {
      label: t("sources:library.index.learningMigration"),
      detail: t("sources:library.index.learningMigrationDetail"),
      tone: "warning",
    };
  }
  if (status === "failed") {
    return {
      label: formatFailedReadingIndexLabel(item, t),
      detail: formatFailedReadingIndexDetail(item, t),
      tone: "warning",
    };
  }
  if (status === "pending_materialization") {
    return {
      label: t("sources:library.index.unsupported"),
      detail: formatUnsupportedReadingDetail(item, t),
      tone: "warning",
    };
  }
  return {
    label: t("sources:library.index.notReady"),
    detail: t("sources:library.index.notReadyDetail"),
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
  if (mode === "sentence_study") return SentenceStudyIcon;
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

const formatShelfItemTime = (
  item: SourceShelfItem,
  { formatter, t }: SourceLibraryLocalization,
) => {
  const value = item.published_at || item.updated_at;
  if (!value) return t("sources:library.noTimestamp");
  const formatted = formatter.formatInstant(value, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return formatted || t("sources:library.noTimestamp");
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

export function SourceLibraryMessageBanner({
  message,
  tone,
  onRetry,
  onDismiss,
}: {
  message: ReactNode;
  tone: "status" | "alert";
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const { t } = useI18n();
  if (!message) return null;
  return (
    <div
      className="mb-4 flex items-start gap-3 rounded-lg border border-border bg-surface-card px-4 py-3 text-sm text-text-muted shadow-soft"
      role={tone}
    >
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 font-semibold text-action-primary-bg hover:underline"
        >
          {t("sources:library.actions.tryAgain")}
        </button>
      ) : null}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 text-text-muted hover:text-text-primary"
          aria-label={t("sources:library.actions.dismissMessage")}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

const localBookPlaceholderSummaries = new Set([
  "Local EPUB resource",
  "Local PDF resource",
  "Local book resource",
  "Local library item ready for learning.",
  ...["MOBI", "AZW", "AZW3"].map(
    (format) =>
      `Local ${format} resource. Conversion to EPUB is required before reading.`,
  ),
]);

function buildLocalShelfSourceCard({
  activeSourceType,
  item,
  localization,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  item: SourceShelfItem;
  localization: SourceLibraryLocalization;
}): SourceCard {
  const summary = item.summary?.trim() ?? "";
  return {
    id: `local:${item.item_db_id}`,
    sourceType: getSourceTypeForShelf(activeSourceType),
    itemId: item.item_id,
    collectionId: getCollectionIdForShelf(activeSourceType),
    title: item.title,
    subtitle: formatShelfItemTime(item, localization),
    summary: localBookPlaceholderSummaries.has(summary) ? "" : summary,
    stat: formatShelfItemTime(item, localization),
    coverGlyph: getShelfBookMonogram(item.title),
    coverTone: getShelfBookAccent(item.title),
    coverImage: resolveListCoverImageUrl(item) || undefined,
  };
}

function buildLocalShelfModes(
  item: SourceShelfItem,
  localization: SourceLibraryLocalization,
): LearningMode[] {
  const { formatter, t } = localization;
  const entries = Object.entries(item.mode_capabilities ?? {});
  return [...entries]
    .sort((a, b) => {
      const rankDiff =
        getShelfModeCapabilityRank(b[1]) - getShelfModeCapabilityRank(a[1]);
      if (rankDiff !== 0) return rankDiff;
      return formatter.compare(a[0], b[0]);
    })
    .filter(([, capability]) => capability !== "unsupported")
    .map(([mode]) => {
      const copy = getShelfModeCopy(mode, t);
      return {
        id: mode,
        title: copy.title,
        description: copy.description,
        path: mode,
        icon: getShelfModeIcon(mode),
      };
    });
}

function isRemovableLibraryBook(item: SourceShelfItem) {
  return (
    item.item_type === "book" &&
    typeof item.item_id === "string" &&
    item.item_id.trim().length > 0 &&
    item.source_format?.trim().toLowerCase() !== "plain_text"
  );
}

export function LocalShelfDetail({
  activeSourceId,
  activeSourceType,
  item,
  onBack,
  onOpen,
  onRemove,
  onCoverRevisionChanged,
}: {
  activeSourceId?: string;
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  item: SourceShelfItem;
  onBack: () => void;
  onOpen: (item: SourceShelfItem, mode: string) => Promise<void>;
  onRemove?: () => void;
  onCoverRevisionChanged?: (itemDbId: number) => void;
}) {
  const { formatter, t } = useI18n();
  const localization = { formatter, t };
  const sourceCard = buildLocalShelfSourceCard({
    activeSourceType,
    item,
    localization,
  });
  const sourceModes = buildLocalShelfModes(item, localization);
  const indexState = getShelfIndexPresentation(item, localization);
  const canRemove =
    onRemove &&
    activeSourceId === BOOKS_LIBRARY_SOURCE_ID &&
    isRemovableLibraryBook(item);

  return (
    <main className="navigation-content-entrance relative z-10 mx-auto w-full max-w-5xl px-3 pb-[calc(5rem+env(safe-area-inset-bottom,0px))] pt-4 sm:px-5 sm:pb-20 sm:pt-8 lg:px-10">
      <div className="mb-3 sm:mb-4">
        <BackIconButton
          data-shelf-detail-back
          label={t("sources:library.actions.back")}
          onClick={onBack}
        />
      </div>
      <div className="grid gap-6 sm:grid-cols-[minmax(8rem,10rem)_minmax(0,1fr)] sm:gap-8">
        <div className="mx-auto w-full max-w-32 sm:mx-0 sm:max-w-none">
          <CoverCard
            item={sourceCard}
            imagePriority={sourceCard.coverImage ? "high" : undefined}
            onCoverRevisionChanged={() =>
              onCoverRevisionChanged?.(item.item_db_id)
            }
          />
        </div>
        <div className="min-w-0">
          <header className="mb-6">
            <h1 className="break-words font-serif text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-4xl">
              {item.title}
            </h1>
            {sourceCard.summary ? (
              <p className="mt-2 max-w-2xl text-sm leading-relaxed text-text-secondary sm:text-base">
                {sourceCard.summary}
              </p>
            ) : null}
          </header>

          {indexState ? (
            <div className="mb-6 rounded-2xl border border-border-default bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft">
              <p className="mb-1 font-semibold text-text-primary">
                {indexState.label}
              </p>
              <p>{indexState.detail}</p>
            </div>
          ) : null}

          <h2 className="mb-2 text-sm font-semibold text-text-secondary">
            {t("sources:library.modes.sectionTitle")}
          </h2>

          {sourceModes.length > 0 ? (
            <div className="divide-y divide-border-default rounded-2xl border border-border-default bg-surface-card">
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
                    className="relative flex w-full items-center gap-3 px-4 py-3 text-start transition-colors first:rounded-t-2xl last:rounded-b-2xl enabled:hover:bg-surface-raisedHover focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-55"
                  >
                    <ModeIcon
                      className="size-5 shrink-0 text-text-secondary"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-text-primary">
                        {mode.title}
                      </span>
                      <span className="block text-sm text-text-muted">
                        {mode.description}
                      </span>
                    </span>
                    <ForwardChevronIcon
                      className="size-4 shrink-0 text-text-muted"
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="rounded-2xl border border-border-default bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft">
              {t("sources:library.modes.none")}
            </p>
          )}
          {canRemove ? (
            <button
              type="button"
              onClick={onRemove}
              aria-label={t("content:libraryRemoval.a11y", {
                title: item.title,
              })}
              className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium text-text-secondary transition-colors hover:bg-status-error-fg/10 hover:text-status-error-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              {t("content:libraryRemoval.action")}
            </button>
          ) : null}
        </div>
      </div>
    </main>
  );
}

export function LocalShelfGrid({
  activeSourceType,
  items,
  onSelectItem,
  onRemove,
  onCoverRevisionChanged,
}: {
  activeSourceType: LocalSourceLibrarySource["source_type"] | undefined;
  items: SourceShelfItem[];
  onSelectItem: (item: SourceShelfItem) => void;
  onRemove?: (item: SourceShelfItem) => void;
  onCoverRevisionChanged?: (itemDbId: number) => void;
}) {
  const { formatter, t } = useI18n();
  const localization = { formatter, t };
  return (
    <div className={libraryPortraitGridClass}>
      {items.map((item, index) => {
        const coverImageUrl = resolveListCoverImageUrl(item);
        const indexState = getShelfIndexPresentation(item, localization);
        const CoverFallbackIcon =
          activeSourceType === "audiobook"
            ? Headphones
            : activeSourceType === "visual-reading"
              ? Images
              : BookOpen;

        const canRemove = onRemove && isRemovableLibraryBook(item);
        return (
          <article
            key={item.item_db_id}
            className="group relative min-w-0 transition-transform motion-safe:hover:-translate-y-0.5 motion-reduce:transition-none"
          >
            <button
              type="button"
              data-shelf-item-id={item.item_db_id}
              aria-label={t(
                activeSourceType === "visual-reading"
                  ? "sources:library.a11y.openItem"
                  : "sources:library.a11y.openItemDetails",
                { title: item.title },
              )}
              onClick={() => onSelectItem(item)}
              className="flex h-full w-full flex-col text-start focus:outline-none focus:ring-2 focus:ring-action-primary-bg/25"
            >
              <div
                className={`source-shelf-cover cover-reveal-boundary relative aspect-[2/3] overflow-hidden rounded-xl border border-border-default bg-surface-raised shadow-soft transition-all group-hover:shadow-card ${
                  coverImageUrl
                    ? ""
                    : `bg-gradient-to-br ${getShelfBookAccent(item.title)}`
                }`}
              >
                {coverImageUrl ? (
                  <CachedImage
                    src={coverImageUrl}
                    alt={item.title}
                    loading={index === 0 ? "eager" : "lazy"}
                    decoding="async"
                    fetchPriority={index === 0 ? "high" : "auto"}
                    data-shelf-cover="true"
                    onRevisionChanged={() =>
                      onCoverRevisionChanged?.(item.item_db_id)
                    }
                    className="source-shelf-cover-image h-full w-full object-cover"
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
                {coverImageUrl ? (
                  <CoverRevealPlaceholder variant="book" />
                ) : null}
                <div className="source-shelf-cover-decoration absolute inset-0 bg-gradient-to-t from-surface-inverse/35 via-transparent to-surface-raised/25" />
                <span className="source-shelf-cover-decoration absolute bottom-2 start-2 text-base font-bold text-text-inverse/95">
                  {getShelfBookMonogram(item.title)}
                </span>
                {indexState ? (
                  <span
                    aria-label={t("sources:library.index.statusA11y", {
                      status: indexState.label,
                    })}
                    className={`absolute top-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold leading-tight ${
                      canRemove
                        ? "start-2 max-w-[calc(100%-4rem)]"
                        : "end-2 max-w-[calc(100%-1rem)]"
                    } ${indexBadgeClass(indexState.tone)}`}
                  >
                    <span className={canRemove ? "truncate" : undefined}>
                      {indexState.label}
                    </span>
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
                  {formatShelfItemTime(item, localization)}
                </p>
              </div>
            </button>
            {canRemove && onRemove ? (
              <LibraryCoverMenu
                label={t("sources:library.bookOverlay.options", {
                  title: item.title,
                })}
                actions={[
                  {
                    id: "remove",
                    label: t("content:libraryRemoval.a11y", {
                      title: item.title,
                    }),
                    tooltip: t("content:libraryRemoval.action"),
                    icon: <Trash2 className="size-4" aria-hidden="true" />,
                    destructive: true,
                    onSelect: () => onRemove(item),
                  },
                ]}
              />
            ) : null}
          </article>
        );
      })}
    </div>
  );
}

export default function SourceLibraryView() {
  const { formatMessage, formatter, locale, t } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSourceId = BOOKS_LIBRARY_SOURCE_ID;
  const [activeLibraryCollectionKey, setActiveLibraryCollectionKey] = useState<
    string | null
  >(() => getSearchParamValue(searchParams, "collection"));
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const shelfScrollRef = useRef<HTMLDivElement>(null);
  const shelfReturn = useRef<{ itemId: number; top: number } | null>(null);
  const returningFromDetail = useRef(false);
  const openIntent = useRef<object | null>(null);
  const selectShelfItem = useCallback((itemId: number | null) => {
    openIntent.current = null;
    setSelectedItemId(itemId);
  }, []);
  const returnToShelf = useCallback(() => {
    returningFromDetail.current = true;
    selectShelfItem(null);
  }, [selectShelfItem]);
  const removalDetailRef = useRef<{ itemId: string; itemDbId: number } | null>(
    null,
  );
  const [shelfSearchQuery, setShelfSearchQuery] = useState("");
  const [refreshingShelf, setRefreshingShelf] = useState(false);
  const { addToast } = useToast();
  const { openFilePicker } = useWebContentUploads();
  const shelfRefreshFlight = useRef<object | null>(null);
  useEffect(
    () => () => {
      shelfRefreshFlight.current = null;
    },
    [],
  );
  const [shelfIndexingActive, setShelfIndexingActive] = useState(false);
  const [readingIndexProgressLabel, setReadingIndexProgressLabel] = useState<
    string | null
  >(null);
  const [collectionConfirmation, setCollectionConfirmation] = useState<
    string | null
  >(null);
  const indexPollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const lastReadingIndexGenerationRef = useRef<number | null>(null);
  const hasPendingReadingIndexesRef = useRef(false);
  const shelfIndexingActiveRef = useRef(false);
  const lastReadingIndexStatusActiveRef = useRef(false);
  const lastPendingIdleReloadGenerationRef = useRef<number | null>(null);
  const cache = getWebClientCache();
  const shelf = useSourceLibraryReadModel({
    cache,
    queryClient: getWebClientReadQueryClient(),
    request: authFetch,
    locale,
    sourceId: activeSourceId,
    collectionKey: activeLibraryCollectionKey,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
  });
  const {
    sources,
    directoryItemCount,
    isLoading: loading,
    isLoadingMore: loadingMoreShelf,
  } = shelf.data;
  const refreshLibrary = shelf.actions.refresh;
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
    (collectionKey: string | null) => {
      const nextParams = new URLSearchParams();
      if (collectionKey) nextParams.set("collection", collectionKey);
      setSearchParams(nextParams, { replace: true });
    },
    [setSearchParams],
  );

  const loadData = useCallback(
    async (options?: { showLoading?: boolean; automatic?: boolean }) => {
      if (options?.automatic && (shelf.data.failure || shelf.data.stateFailure))
        return;
      return refreshLibrary();
    },
    [refreshLibrary, shelf.data.failure, shelf.data.stateFailure],
  );
  useContentUploadShelfRefresh(cache, refreshLibrary, "reading");
  useEffect(() => {
    const pending = sourcesHavePendingReadingIndexes(sources);
    hasPendingReadingIndexesRef.current = pending;
    if (pending) {
      setShelfIndexingActiveValue(true);
      setReadingIndexProgressLabel(
        (current) => current ?? t("sources:library.index.indexingShelf"),
      );
    }
  }, [setShelfIndexingActiveValue, sources, t]);

  useEffect(() => clearIndexPollTimeout, [clearIndexPollTimeout]);

  const activeSource = useMemo(
    () => sources.find((source) => source.source_id === activeSourceId) ?? null,
    [activeSourceId, sources],
  );
  const libraryCollectionOptions = useMemo(
    () => buildLibraryCatalogCollectionOptions(activeSource),
    [activeSource],
  );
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
  const searchCommittedShelf = useCallback(
    async (request: SourceShelfSearchRequest) => {
      const runtime = getLocalDataRuntime(cache);
      if (!runtime) throw new CacheReadError("unavailable");
      const resource = libraryPageLocalResource(authFetch, {
        sourceId: request.sourceId,
        collectionKey: request.collectionKey,
        locale,
        limit: request.itemsOffset + request.itemsLimit,
        search: request.searchQuery,
      });
      const saved = await resource.read(await runtime.context());
      const source = saved.data?.source;
      if (!source) throw new CacheReadError("unavailable");
      return {
        sources: [
          {
            ...source,
            items: source.items.slice(request.itemsOffset),
            items_offset: request.itemsOffset,
            items_limit: request.itemsLimit,
            has_more_items: saved.data?.hasMoreLocal ?? false,
          },
        ],
      };
    },
    [cache, locale],
  );
  const shelfSearch = useSourceShelfSearch({
    cache,
    collectionKey: activeLibraryCollectionKey,
    pageSize: LOCAL_LIBRARY_PAGE_SIZE,
    query: shelfSearchQuery,
    revision: shelf.data.sources,
    search: searchCommittedShelf,
    sourceId: activeSourceId,
  });
  const searchError = shelfSearch.data.error;
  const searchFailureMessage = searchError
    ? formatMessage(
        getActionFailureFeedback(searchError, {
          titleDescriptor: describeMessage(
            "sources:library.errors.searchTitle",
          ),
          messageDescriptor: describeMessage(
            "sources:library.errors.searchMessage",
          ),
        }).messageDescriptor,
      )
    : null;
  const filteredItems = shelfSearch.data.isActive
    ? shelfSearch.data.items
    : collectionFilteredItems;
  const activeItemCount = activeCollection
    ? activeCollection.count
    : (directoryItemCount ??
      activeSource?.item_count ??
      collectionFilteredItems.length);
  const activeModeCount = useMemo(
    () => countAvailableModes(activeSource),
    [activeSource],
  );
  const aiOrganizerSource =
    activeSource &&
    supportsLibraryCollectionOrganizer(activeSource) &&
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
  const openedItemId = selectedItem?.item_db_id;
  useLayoutEffect(() => {
    const container = shelfScrollRef.current;
    if (!container) return;
    if (openedItemId != null) {
      container.scrollTop = 0;
      container
        .querySelector<HTMLButtonElement>("[data-shelf-detail-back]")
        ?.focus({ preventScroll: true });
    } else {
      const checkpoint = shelfReturn.current;
      const returning = returningFromDetail.current;
      shelfReturn.current = null;
      returningFromDetail.current = false;
      if (!returning || !checkpoint) return;
      const opener = container.querySelector<HTMLButtonElement>(
        `[data-shelf-item-id="${checkpoint.itemId}"]`,
      );
      if (!opener) return;
      container.scrollTop = checkpoint.top;
      opener.focus({ preventScroll: true });
    }
  }, [openedItemId]);
  useLayoutEffect(
    () => () => {
      openIntent.current = null;
    },
    [selectedItem?.item_id],
  );
  const removal = useLibraryEntryRemoval({
    cache: getWebClientCache(),
    onRemoved: (target) => {
      // Hard invalidation can withdraw selectedItem before this callback. The
      // request-owned detail identity survives that, without clearing a newer
      // detail selected while the mutation was in flight.
      const detail = removalDetailRef.current;
      if (detail?.itemId === target.itemId) {
        removalDetailRef.current = null;
        if (selectedItemId === detail.itemDbId) {
          selectShelfItem(null);
          updateLibrarySearchParams(activeLibraryCollectionKey);
        }
      }
      addToast(
        t("content:libraryRemoval.success", { title: target.title }),
        "success",
      );
    },
    onFailure: (error) => {
      reportWebActionFailure(error, { operation: "source_library.remove" });
    },
  });
  useAnalyticsStoppingPoint(!loading && !shelf.data.failure && !selectedItem);
  useDetailedActivitySource({
    ownerId: "web:source-library",
    domain: "library",
    activity: "browsing",
    title: t("sources:library.activityTitle"),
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
    if (searchError)
      reportWebActionFailure(searchError, {
        operation: "source_library.search",
      });
  }, [searchError]);
  useEffect(() => {
    if (!activeSource || !shelf.data.hasDirectory) return;
    if (
      activeLibraryCollectionKey &&
      !libraryCollectionOptions.some(
        (option) => option.key === activeLibraryCollectionKey,
      )
    ) {
      setActiveLibraryCollectionKey(null);
      updateLibrarySearchParams(null);
    }
  }, [
    activeLibraryCollectionKey,
    activeSource,
    libraryCollectionOptions,
    shelf.data.hasDirectory,
    updateLibrarySearchParams,
  ]);

  useEffect(() => {
    if (selectedItemId != null && !selectedItem) {
      selectShelfItem(null);
    }
  }, [selectedItem, selectedItemId, selectShelfItem]);

  const handleSelectLibraryCollection = useCallback(
    (collectionKey: string | null) => {
      setActiveLibraryCollectionKey(collectionKey);
      selectShelfItem(null);
      updateLibrarySearchParams(collectionKey);
    },
    [selectShelfItem, updateLibrarySearchParams],
  );

  const { loadMore: loadMoreShelf } = shelf.actions;
  const { loadMore: loadMoreSearchResults } = shelfSearch.actions;
  const handleLoadMoreShelfItems = useCallback(() => {
    if (shelfSearch.data.isActive) {
      void loadMoreSearchResults();
      return;
    }
    void loadMoreShelf();
  }, [loadMoreShelf, loadMoreSearchResults, shelfSearch.data.isActive]);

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
              ? formatReadingIndexProgressLabel(status.stats ?? {}, {
                  formatter,
                  t,
                })
              : t("sources:library.index.indexingShelf"),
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
          await loadData({ showLoading: false, automatic: true });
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
            (current) => current ?? t("sources:library.index.indexingShelf"),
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
            (current) => current ?? t("sources:library.index.indexingShelf"),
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
  }, [
    clearIndexPollTimeout,
    formatter,
    loadData,
    locale,
    setShelfIndexingActiveValue,
    t,
  ]);

  const handleRefreshShelf = useCallback(async () => {
    if (shelfRefreshFlight.current) return;
    const flight = {};
    shelfRefreshFlight.current = flight;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      shelfRefreshFlight.current === flight && runtimeCurrent();
    setCollectionConfirmation(null);
    setRefreshingShelf(true);
    try {
      const refreshed = await loadData({ showLoading: false });
      if (!isCurrent()) return;
      assertReadRefreshSucceeded(refreshed);
    } catch (error) {
      if (!isCurrent()) return;
      resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage(
            "sources:library.errors.refreshTitle",
          ),
          messageDescriptor: describeMessage("common:refreshFailures.library"),
        },
        { operation: "source_library.refresh" },
      );
      addToast(t("common:refreshFailures.library"), "info", 4500);
    } finally {
      if (shelfRefreshFlight.current === flight) {
        shelfRefreshFlight.current = null;
        setRefreshingShelf(false);
      }
    }
  }, [addToast, loadData, t]);

  const handleLibraryCollectionsApplied = useCallback(
    async (successMessage: string) => {
      setActiveLibraryCollectionKey(null);
      selectShelfItem(null);
      setShelfSearchQuery("");
      updateLibrarySearchParams(null);
      await loadData({ showLoading: false });
      setCollectionConfirmation(successMessage);
    },
    [loadData, selectShelfItem, updateLibrarySearchParams],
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
      shelfReturn.current = {
        itemId: item.item_db_id,
        top: shelfScrollRef.current?.scrollTop ?? 0,
      };
      selectShelfItem(item.item_db_id);
    },
    [activeSource, navigate, selectShelfItem],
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
      const intent = {};
      openIntent.current = intent;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const admission = cache.getAdmission();
      const isCurrent = () =>
        openIntent.current === intent &&
        runtimeCurrent() &&
        cache.getAdmission() === admission;
      try {
        const data = await sourceLibraryAdapter.openItem(item.item_db_id, mode);
        if (!isCurrent()) return;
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
        if (!isCurrent()) return;
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "sources:library.errors.modeTitle",
            ),
            messageDescriptor: describeMessage(
              "sources:library.errors.modeMessage",
            ),
          },
          { operation: "source_library.item.open" },
        );
        addToast(formatMessage(feedback.messageDescriptor), "error");
      } finally {
        if (openIntent.current === intent) openIntent.current = null;
      }
    },
    [activeSource, addToast, cache, formatMessage, navigate],
  );

  const shelfIndexingActionLabel = shelfIndexingActive
    ? readingIndexProgressLabel || t("sources:library.index.indexingShelf")
    : null;
  const shelfActionLabel = refreshingShelf
    ? t("sources:library.actions.refreshing")
    : shelfIndexingActionLabel || t("sources:library.actions.refresh");
  const shelfActionAriaLabel = refreshingShelf
    ? t("sources:library.actions.refreshing")
    : shelfIndexingActionLabel || t("sources:library.actions.refresh");
  const shelfActionBusy = refreshingShelf || shelfIndexingActive;
  const shelfSearchNoun = formatShelfSearchNoun(activeSource?.source_type, t);
  const hasShelfSearchQuery = shelfSearchQuery.trim().length > 0;
  // An admitted zero count is usable even before the independent page read.
  const directoryConfirmsEmpty =
    !activeLibraryCollectionKey &&
    shelf.data.directoryConfirmsEmpty &&
    !activeSource?.items.length;
  const shelfFailure = shelf.data.failure;
  const cacheFailureMessage =
    shelfFailure &&
    ((!directoryConfirmsEmpty &&
      (!shelf.data.hasDirectory || !shelf.data.hasPage)) ||
      (shelfFailure instanceof CacheReadError &&
        ["forbidden", "not-found"].includes(shelfFailure.code)))
      ? formatMessage(
          getActionFailureFeedback(shelfFailure, {
            titleDescriptor: describeMessage(
              "sources:library.errors.sourcesTitle",
            ),
            messageDescriptor: describeMessage(
              shelf.data.hasDirectory
                ? "sources:library.errors.itemsMessage"
                : "sources:library.errors.sourcesMessage",
            ),
          }).messageDescriptor,
        )
      : null;
  const showShelfItemCount =
    !cacheFailureMessage &&
    (directoryConfirmsEmpty ||
      (!loading && (activeSource || shelf.data.hasDirectory)));
  const knownShelfItemCount =
    (activeLibraryCollectionKey
      ? activeCollection?.count
      : directoryItemCount) ?? 0;
  const showShelfSkeleton =
    (loading || loadingMoreShelf) &&
    activeSource !== null &&
    !cacheFailureMessage &&
    !hasShelfSearchQuery &&
    filteredItems.length === 0 &&
    knownShelfItemCount > 0;
  const showEmptyBooksPrompt =
    !cacheFailureMessage &&
    !activeLibraryCollectionKey &&
    !hasShelfSearchQuery &&
    filteredItems.length === 0 &&
    (directoryConfirmsEmpty ||
      (!loading &&
        shelf.data.hasDirectory &&
        shelf.data.hasPage &&
        activeItemCount === 0 &&
        !activeSource?.has_more_items));
  const showShelfToolbar =
    !showEmptyBooksPrompt &&
    (!loading || activeSource !== null || Boolean(cacheFailureMessage));
  const loadingInitialShelfSearch = shelfSearch.data.isInitialLoading;
  const loadingMoreDisplayedItems = shelfSearch.data.isActive
    ? shelfSearch.data.isLoadingMore
    : loadingMoreShelf;
  const showPaginationProgress =
    !loading &&
    loadingMoreDisplayedItems &&
    (shelfSearch.data.isActive || filteredItems.length > 0);
  const showEmptyShelf =
    !loading &&
    !loadingInitialShelfSearch &&
    !loadingMoreDisplayedItems &&
    shelf.data.hasPage &&
    !cacheFailureMessage &&
    !searchFailureMessage &&
    filteredItems.length === 0;

  return (
    <>
      <div
        ref={shelfScrollRef}
        data-source-library-scroll
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
      >
        <div className="fixed inset-x-0 top-0 h-56 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-transparent lg:hidden" />
        <div
          className="fixed inset-0 opacity-[0.025] pointer-events-none lg:hidden"
          style={{
            backgroundImage:
              "linear-gradient(color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--color-border-default) 50%, transparent) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        {selectedItem && activeSource ? (
          <LocalShelfDetail
            activeSourceId={activeSource.source_id}
            activeSourceType={activeSource.source_type}
            item={selectedItem}
            onCoverRevisionChanged={shelf.actions.recoverCover}
            onBack={returnToShelf}
            onOpen={handleOpen}
            onRemove={() => {
              if (removal.data.isRemoving) return;
              removalDetailRef.current = {
                itemId: selectedItem.item_id,
                itemDbId: selectedItem.item_db_id,
              };
              removal.actions.request({
                kind: "reading",
                itemId: selectedItem.item_id,
                title: selectedItem.title,
              });
            }}
          />
        ) : (
          <LibraryHubContent
            title={t("sources:library.title")}
            className="pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-12"
          >
            {showShelfToolbar ? (
              <LibraryHubToolbar
                summary={
                  showShelfItemCount ? (
                    <p className="flex min-w-0 items-center gap-2 text-sm text-text-muted">
                      <span className="shrink-0 font-semibold text-text-secondary">
                        {formatItemCount(activeItemCount, { formatter, t })}
                      </span>
                      {activeSource ? (
                        <>
                          <span
                            className="h-1 w-1 shrink-0 rounded-full bg-border-default"
                            aria-hidden="true"
                          />
                          <span className="shrink-0">
                            {t("sources:library.modeCount", {
                              count: activeModeCount,
                              formattedCount:
                                formatter.formatNumber(activeModeCount),
                            })}
                          </span>
                        </>
                      ) : null}
                    </p>
                  ) : null
                }
                search={
                  activeSource ? (
                    <LibraryHubSearchInput
                      ariaLabel={t("sources:library.search.label", {
                        noun: shelfSearchNoun,
                      })}
                      clearLabel={t("sources:library.actions.clearSearch")}
                      clearTitle={t("sources:library.actions.clearSearchTitle")}
                      onChange={setShelfSearchQuery}
                      placeholder={t("sources:library.search.placeholder", {
                        noun: shelfSearchNoun,
                      })}
                      value={shelfSearchQuery}
                    />
                  ) : undefined
                }
                actions={
                  <>
                    <WebContentUploadPickerButton
                      onClick={() => openFilePicker("reading")}
                      variant="primary"
                    />
                    <button
                      type="button"
                      aria-label={shelfActionAriaLabel}
                      title={shelfActionLabel}
                      onClick={() => void handleRefreshShelf()}
                      className={`inline-flex h-10 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-card text-text-muted shadow-soft transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-focus-ring/50 disabled:cursor-not-allowed disabled:opacity-50 ${
                        shelfActionBusy ? "w-auto gap-2 px-4" : "w-10"
                      }`}
                      disabled={loading || shelfActionBusy}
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
                      {shelfActionBusy ? (
                        <span className="max-w-[18rem] truncate text-sm font-semibold">
                          {shelfActionLabel}
                        </span>
                      ) : null}
                    </button>
                  </>
                }
              />
            ) : null}

            <SourceLibraryMessageBanner
              message={cacheFailureMessage ?? collectionConfirmation}
              tone={cacheFailureMessage ? "alert" : "status"}
              onRetry={
                cacheFailureMessage
                  ? () => void shelf.actions.retry()
                  : undefined
              }
              onDismiss={
                !cacheFailureMessage && collectionConfirmation
                  ? () => setCollectionConfirmation(null)
                  : undefined
              }
            />

            {showEmptyBooksPrompt ? (
              <LibraryHubEmptyState
                icon={BookOpen}
                title={t("sources:library.empty.sourcesTitle")}
                message={t("sources:uploads.drop.supportedA11y")}
                addAction={{
                  label: t("navigation:dashboard.setup.addBook"),
                  onClick: () => openFilePicker("reading"),
                }}
              />
            ) : activeSource ? (
              <div>
                {shelf.data.hasDirectory ? (
                  <LibraryCollectionFilter
                    action={
                      aiOrganizerSource ? (
                        <LibraryCollectionOrganizer
                          key={getWebClientCache().getScope() ?? "unbound"}
                          source={aiOrganizerSource}
                          onApplied={handleLibraryCollectionsApplied}
                        />
                      ) : undefined
                    }
                    activeCollectionKey={activeLibraryCollectionKey}
                    itemCount={
                      directoryItemCount ??
                      activeSource?.item_count ??
                      (shelf.data.hasPage ? activeSource.items.length : null)
                    }
                    onSelect={handleSelectLibraryCollection}
                    options={libraryCollectionOptions}
                  />
                ) : null}

                {activeSource ? (
                  <section
                    aria-label={t("sources:library.a11y.shelfItems", {
                      title: activeSource.title,
                    })}
                  >
                    {searchFailureMessage ? (
                      <SourceLibraryMessageBanner
                        message={searchFailureMessage}
                        tone="alert"
                        onRetry={() => void shelfSearch.actions.retry()}
                      />
                    ) : null}
                    {showShelfSkeleton ? (
                      <div
                        role="status"
                        aria-label={t("sources:library.loading.shelfItems")}
                      >
                        <SourceShelfSkeleton
                          count={Math.min(knownShelfItemCount, 6)}
                        />
                      </div>
                    ) : null}
                    {!loadingInitialShelfSearch && filteredItems.length > 0 ? (
                      <LocalShelfGrid
                        activeSourceType={activeSource.source_type}
                        items={filteredItems}
                        onCoverRevisionChanged={shelf.actions.recoverCover}
                        onSelectItem={handleSelectItem}
                        onRemove={
                          activeSource.source_id === BOOKS_LIBRARY_SOURCE_ID
                            ? (item) => {
                                if (removal.data.isRemoving) return;
                                removalDetailRef.current = null;
                                removal.actions.request({
                                  kind: "reading",
                                  itemId: item.item_id,
                                  title: item.title,
                                });
                              }
                            : undefined
                        }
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
                          {t("sources:library.search.loading")}
                        </span>
                      </div>
                    ) : null}
                    {shelf.data.isLoadMoreError ? (
                      <SourceLibraryMessageBanner
                        message={t("sources:library.errors.itemsMessage")}
                        tone="alert"
                        onRetry={() => void shelf.actions.retryPages()}
                      />
                    ) : null}
                    <div
                      ref={loadMoreSentinelRef}
                      className="h-8"
                      aria-hidden="true"
                    />
                    {showPaginationProgress ? (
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
                            ? t("sources:library.search.loadingMore")
                            : t("sources:library.loading.shelfItems")}
                        </span>
                      </div>
                    ) : null}
                    {showEmptyShelf ? (
                      <div className="mx-auto flex max-w-md flex-col items-center px-4 py-8 text-center sm:py-12">
                        {hasShelfSearchQuery ? (
                          <>
                            <SearchX
                              className="mb-3 size-8 text-text-muted"
                              aria-hidden="true"
                            />
                            <div role="status">
                              <p className="font-semibold text-text-primary">
                                {t("sources:library.search.noneTitle", {
                                  noun: shelfSearchNoun,
                                })}
                              </p>
                              <p className="mt-1 text-sm text-text-muted">
                                {t("sources:library.search.noneMessage")}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setShelfSearchQuery("");
                                shelfScrollRef.current
                                  ?.querySelector<HTMLInputElement>(
                                    'input[type="search"]',
                                  )
                                  ?.focus();
                              }}
                              className="mt-3 min-h-10 rounded-full px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-surface-raisedHover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              {t("sources:library.actions.showAll")}
                            </button>
                          </>
                        ) : (
                          <p role="status" className="text-sm text-text-muted">
                            {t("sources:library.empty.shelf")}
                          </p>
                        )}
                      </div>
                    ) : null}
                  </section>
                ) : (
                  <div className="rounded-lg border border-dashed border-border-default bg-surface-card p-6 text-sm text-text-muted shadow-soft">
                    {t("sources:library.empty.shelf")}
                  </div>
                )}
              </div>
            ) : shelf.data.directoryConfirmsEmpty && !cacheFailureMessage ? (
              <div className="navigation-content-entrance rounded-lg border border-border bg-surface-card p-5 shadow-soft">
                <p className="text-sm text-text-muted">
                  {t("sources:library.empty.shelf")}
                </p>
              </div>
            ) : null}
          </LibraryHubContent>
        )}
      </div>
      <LibraryEntryRemovalDialog removal={removal} />
    </>
  );
}
