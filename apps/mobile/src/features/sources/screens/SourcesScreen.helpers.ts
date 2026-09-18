import { BookOpen, Headphones, Images } from "lucide-react-native";
import type {
  LocalSourceLibraryCollection,
  LocalSourceLibrarySource,
  SourceShelfItem,
} from "@lumoralingo/api";
import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";

import type { ColorTokens } from "../../../styles/tokens";

export type SourcesLocalization = {
  formatter: LocaleFormatter;
  t: I18nRuntime["t"];
};

/** Built-in navigation exists independently of the account-scoped directory. */
export const SOURCE_SHELVES = [
  { source_id: "builtin:reading:local", source_type: "reading" },
  { source_id: "builtin:visual-reading:local", source_type: "visual-reading" },
  { source_id: "builtin:audiobook:local", source_type: "audiobook" },
] as const;

export const BUILTIN_LOCAL_SOURCE_IDS = new Set<string>(
  SOURCE_SHELVES.map((source) => source.source_id),
);

export const isBuiltinLocalSource = (source: LocalSourceLibrarySource) =>
  BUILTIN_LOCAL_SOURCE_IDS.has(source.source_id);

export const formatSourceTypeLabel = (
  sourceType: string | undefined,
  t: I18nRuntime["t"],
) => {
  if (sourceType === "reading") {
    return t("sources:library.sourceTypes.reading");
  }
  if (sourceType === "podcast") {
    return t("sources:library.sourceTypes.podcast");
  }
  if (sourceType === "visual-reading") {
    return t("sources:library.sourceTypes.visualReading");
  }
  if (sourceType === "audiobook") {
    return t("sources:library.sourceTypes.audiobook");
  }
  return t("sources:library.sourceTypes.other");
};

export const formatShelfSearchNoun = (
  sourceType: string | undefined,
  t: I18nRuntime["t"],
) => {
  if (sourceType === "reading") {
    return t("sources:library.searchNouns.reading");
  }
  if (sourceType === "podcast") {
    return t("sources:library.searchNouns.podcast");
  }
  if (sourceType === "visual-reading") {
    return t("sources:library.searchNouns.visualReading");
  }
  if (sourceType === "audiobook") {
    return t("sources:library.searchNouns.audiobook");
  }
  return t("sources:library.searchNouns.other");
};

export const formatModeLabel = (mode: string, t: I18nRuntime["t"]) => {
  switch (mode) {
    case "reading":
      return t("sources:library.modes.reading.title");
    case "sentence_study":
      return t("sources:library.modes.sentenceStudy.title");
    case "audiobook_casual":
      return t("sources:library.modes.audiobookCasual.title");
    case "audiobook_timeline":
      return t("sources:library.modes.audiobookTimeline.title");
    case "visual_reading":
      return t("sources:library.modes.visualReading.title");
    case "pdf":
      return t("sources:library.modes.pdf.title");
    default:
      return t("sources:library.modes.other.title");
  }
};

export const formatModeDescription = (mode: string, t: I18nRuntime["t"]) => {
  switch (mode) {
    case "reading":
      return t("sources:library.modes.reading.description");
    case "sentence_study":
      return t("sources:library.modes.sentenceStudy.description");
    case "audiobook_casual":
      return t("sources:library.modes.audiobookCasual.description");
    case "audiobook_timeline":
      return t("sources:library.modes.audiobookTimeline.description");
    case "visual_reading":
      return t("sources:library.modes.visualReading.description");
    case "pdf":
      return t("sources:library.modes.pdf.description");
    default:
      return t("sources:library.modes.other.description");
  }
};

export const getCapabilityRank = (capability: string) => {
  if (capability === "native") return 3;
  if (capability === "derivable") return 2;
  if (capability === "unsupported") return 1;
  return 0;
};

const READING_INDEX_PENDING_STATUSES = new Set([
  "discovered",
  "queued",
  "indexing",
  "pending",
]);

const READING_INDEX_BLOCKING_STATUSES = new Set([
  ...READING_INDEX_PENDING_STATUSES,
  "failed",
  "migration_blocked",
  "pending_materialization",
]);

export type ShelfIndexPresentation = {
  label: string;
  detail: string;
  progressLabel?: string | null;
  tone: "info" | "muted" | "warning";
};

export type LibraryCollectionOption = {
  count: number;
  key: string;
  label: string;
  matchRules: LocalSourceLibraryCollection["match_rules"];
  summary?: string | null;
};

const normalizeShelfIndexStatus = (item: SourceShelfItem) => {
  const status = item.index_status?.trim();
  return status || null;
};

const isDrmIndexFailure = (item: SourceShelfItem) =>
  item.index_error?.toLowerCase().includes("drm") ?? false;

const formatIndexedUnitsLabel = (
  item: SourceShelfItem,
  { formatter, t }: SourcesLocalization,
) => {
  const count = item.indexed_units;
  if (typeof count !== "number" || count <= 0) return null;
  return t("sources:library.unitCount", {
    count,
    formattedCount: formatter.formatNumber(count),
  });
};

const formatFailedReadingIndexDetail = (
  item: SourceShelfItem,
  t: I18nRuntime["t"],
) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (isDrmIndexFailure(item)) {
    return sourceFormat && sourceFormat !== "EPUB"
      ? t("sources:library.index.formatDrmBlockedDetail", {
          format: sourceFormat,
        })
      : t("sources:library.index.drmBlockedDetail");
  }
  return sourceFormat && sourceFormat !== "EPUB"
    ? t("sources:library.index.formatConversionFailedDetail", {
        format: sourceFormat,
      })
    : t("sources:library.index.conversionFailedDetail");
};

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

export const isReadingIndexPending = (item: SourceShelfItem) => {
  const status = normalizeShelfIndexStatus(item);
  return status ? READING_INDEX_PENDING_STATUSES.has(status) : false;
};

export const isReadingModeBlockedByIndex = (
  item: SourceShelfItem,
  mode: string,
) => {
  if (mode !== "reading" && mode !== "sentence_study") return false;
  const status = normalizeShelfIndexStatus(item);
  if (status === "too_many_units") return mode === "sentence_study";
  return status ? READING_INDEX_BLOCKING_STATUSES.has(status) : false;
};

export const getShelfIndexPresentation = (
  item: SourceShelfItem,
  localization: SourcesLocalization,
): ShelfIndexPresentation | null => {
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
  if (status === "discovered" || status === "queued" || status === "pending") {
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
      label: isDrmIndexFailure(item)
        ? t("sources:library.index.drmBlocked")
        : t("sources:library.index.conversionFailed"),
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

export const libraryCollectionMatchesItem = (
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

export const getBookTone = (seed: string, colors: ColorTokens) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tones = [
    {
      cover: colors.status.warning,
      spine: colors.text.primary,
      text: colors.text.inverse,
    },
    {
      cover: colors.status.info,
      spine: colors.action.infoBg,
      text: colors.text.inverse,
    },
    {
      cover: colors.status.success,
      spine: colors.text.primary,
      text: colors.text.inverse,
    },
    {
      cover: colors.action.infoBg,
      spine: colors.action.primaryBg,
      text: colors.text.inverse,
    },
    {
      cover: colors.text.secondary,
      spine: colors.text.primary,
      text: colors.text.inverse,
    },
  ];
  return tones[n % tones.length];
};

export const getBookMonogram = (title: string) => {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? "B"}${words[1][0] ?? "K"}`.toUpperCase();
};

export const formatShelfItemTime = (
  item: SourceShelfItem,
  { formatter, t }: SourcesLocalization,
) => {
  const value = item.published_at || item.updated_at;
  if (!value) return t("sources:library.noTimestamp");
  return (
    formatter.formatInstant(value, {
      year: "numeric",
      month: "short",
      day: "numeric",
    }) || t("sources:library.noTimestamp")
  );
};

export const getFallbackIcon = (sourceType?: string) => {
  if (sourceType === "audiobook") return Headphones;
  if (sourceType === "visual-reading") return Images;
  return BookOpen;
};
