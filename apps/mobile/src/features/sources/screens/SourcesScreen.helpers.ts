import { BookOpen, Headphones, Images } from "lucide-react-native";
import type {
  LocalSourceLibraryCollection,
  LocalSourceLibrarySource,
  SourceDownloadItem,
  SourceShelfItem,
} from "@lumoralingo/api";

import { colorTokens } from "../../../styles/tokens";

export const BUILTIN_LOCAL_SOURCE_IDS = new Set([
  "builtin:reading:local",
  "builtin:visual-reading:local",
  "builtin:audiobook:local",
  "builtin:pdf:local",
]);

export const isBuiltinLocalSource = (source: LocalSourceLibrarySource) =>
  BUILTIN_LOCAL_SOURCE_IDS.has(source.source_id);

export const formatSourceTypeLabel = (sourceType?: string) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "visual-reading") return "Visual Reading";
  if (sourceType === "audiobook") return "Audiobook";
  return "Source";
};

export const formatModeLabel = (mode: string) => {
  switch (mode) {
    case "reading":
      return "Reading";
    case "sentence_study":
      return "Sentence Study";
    case "audiobook_casual":
      return "Casual";
    case "audiobook_timeline":
      return "Timeline";
    case "visual_reading":
      return "Visual Reading";
    case "pdf":
      return "PDF";
    default:
      return mode.replace(/_/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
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
  "not_downloaded",
  "not_ready",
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

const formatIndexedUnitsLabel = (item: SourceShelfItem) => {
  const count = item.indexed_units;
  if (typeof count !== "number" || count <= 0) return null;
  return `${count} ${count === 1 ? "unit" : "units"}`;
};

const formatFailedReadingIndexDetail = (item: SourceShelfItem) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (isDrmIndexFailure(item)) {
    return sourceFormat && sourceFormat !== "EPUB"
      ? `${sourceFormat} DRM blocked. Import a DRM-free EPUB.`
      : "DRM blocked. Import a DRM-free EPUB.";
  }
  return sourceFormat && sourceFormat !== "EPUB"
    ? `${sourceFormat} conversion failed. Import a DRM-free EPUB.`
    : "This book could not be indexed. Import a valid DRM-free EPUB.";
};

const formatUnsupportedReadingDetail = (item: SourceShelfItem) => {
  const sourceFormat = item.source_format?.trim().toUpperCase() ?? "";
  if (sourceFormat === "PDF") return "PDF page rendering is not ready yet.";
  if (sourceFormat) return `${sourceFormat} reading is not supported yet.`;
  return "This local book format is not supported for Reading yet.";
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

export const getShelfItemSortRank = (item: SourceShelfItem) => {
  const status = normalizeShelfIndexStatus(item);
  if (status === "failed" && isDrmIndexFailure(item)) return 100;
  if (status === "pending_materialization") return 90;
  if (status === "failed") return 85;
  if (status === "too_many_units") return 80;
  if (status === "not_downloaded" || status === "not_ready") return 70;
  if (status && READING_INDEX_PENDING_STATUSES.has(status)) return 20;
  return 0;
};

export const getShelfIndexPresentation = (
  item: SourceShelfItem,
): ShelfIndexPresentation | null => {
  const status = normalizeShelfIndexStatus(item);
  if (!status || status === "indexed") return null;
  if (status === "indexing") {
    return {
      label: "Indexing",
      detail: "Reading units are being generated.",
      progressLabel: formatIndexedUnitsLabel(item),
      tone: "info",
    };
  }
  if (status === "discovered" || status === "queued" || status === "pending") {
    return {
      label: "Queued",
      detail: "Waiting for background indexing.",
      tone: "info",
    };
  }
  if (status === "too_many_units") {
    return {
      label: "Too large",
      detail: "Reading is available, but Sentence Study indexing was skipped.",
      progressLabel: formatIndexedUnitsLabel(item),
      tone: "warning",
    };
  }
  if (status === "failed") {
    return {
      label: isDrmIndexFailure(item) ? "DRM blocked" : "Conversion failed",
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
  if (status === "not_downloaded") {
    return {
      label: "Download required",
      detail: "Download this item before Reading modes are available.",
      tone: "muted",
    };
  }
  if (status === "not_ready") {
    return {
      label: "Unavailable",
      detail:
        item.index_error || "This item is not ready for reading modes yet.",
      tone: "muted",
    };
  }
  return {
    label: "Not ready",
    detail: item.index_error || "This book is not ready for reading modes yet.",
    tone: "muted",
  };
};

export const libraryCollectionMatchesItem = (
  item: SourceShelfItem,
  option: LibraryCollectionOption,
) => {
  const folderKey = item.library_folder?.folder_key?.trim();
  if (!folderKey) return false;
  const exactKeys = option.matchRules?.folder_keys ?? [];
  if (exactKeys.includes(folderKey)) return true;
  const prefixes = option.matchRules?.folder_prefixes ?? [];
  return prefixes.some(
    (prefix) => folderKey === prefix || folderKey.startsWith(`${prefix}/`),
  );
};

export const getDownloadTone = (status: string) => {
  if (status === "completed") return "text-action-primary-bg";
  if (status === "downloading" || status === "queued")
    return "text-action-info-bg";
  if (status === "failed" || status === "missing")
    return "text-action-destructive-bg";
  return "text-text-muted";
};

export const getBookTone = (seed: string) => {
  const n = seed.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const tones = [
    {
      cover: colorTokens.status.warning,
      spine: colorTokens.text.primary,
      text: colorTokens.text.inverse,
    },
    {
      cover: colorTokens.status.info,
      spine: colorTokens.action.infoBg,
      text: colorTokens.text.inverse,
    },
    {
      cover: colorTokens.status.success,
      spine: colorTokens.text.primary,
      text: colorTokens.text.inverse,
    },
    {
      cover: colorTokens.action.infoBg,
      spine: colorTokens.action.primaryBg,
      text: colorTokens.text.inverse,
    },
    {
      cover: colorTokens.text.secondary,
      spine: colorTokens.text.primary,
      text: colorTokens.text.inverse,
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
  download: SourceDownloadItem | null,
) => {
  const value =
    download?.updated_at ||
    download?.created_at ||
    item.published_at ||
    item.updated_at;
  if (!value) return "No local timestamp";
  const ts = new Date(value);
  if (Number.isNaN(ts.getTime())) return "No local timestamp";
  return ts.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

export const getFallbackIcon = (sourceType?: string) => {
  if (sourceType === "audiobook") return Headphones;
  if (sourceType === "visual-reading" || sourceType === "pdf") return Images;
  return BookOpen;
};
