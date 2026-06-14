import { BookOpen, Headphones } from "lucide-react-native";
import type {
  LocalSourceLibrarySource,
  SourceDownloadItem,
  SourceShelfItem,
} from "@lumoralingo/api";

import { colorTokens } from "../../../styles/tokens";

export const BUILTIN_LOCAL_SOURCE_IDS = new Set([
  "builtin:reading:local",
  "builtin:visual-reading:local",
  "builtin:audiobook:local",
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

export const getDownloadTone = (status: string) => {
  if (status === "completed") return "text-action-primary-bg";
  if (status === "downloading" || status === "queued") return "text-action-info-bg";
  if (status === "failed" || status === "missing") return "text-action-destructive-bg";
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

export const getFallbackIcon = (sourceType?: string) => {
  if (sourceType === "audiobook") return Headphones;
  return BookOpen;
};
