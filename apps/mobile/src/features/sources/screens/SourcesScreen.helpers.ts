import {
  BookOpen,
  Headphones,
  Radio,
} from "lucide-react-native";
import {
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSubscriptionItem,
} from "@lumoralingo/api";

import { colorTokens } from "../../../styles/tokens";
import { isBuiltinLocalSource } from "../sourceLibraryVisibility";

export type SourceTab = "discover" | "library";
export type DiscoverSourceFilter = "all" | "reading" | "podcast" | "audiobook";

export function shouldShowInitialSourcesLoading({
  activeTab,
  subscriptionsLoading,
  downloadsLoading,
  discoverLoading,
}: {
  activeTab: SourceTab;
  subscriptionsLoading: boolean;
  downloadsLoading: boolean;
  discoverLoading: boolean;
}) {
  const libraryLoading = subscriptionsLoading || downloadsLoading;
  if (activeTab === "discover") {
    return libraryLoading || discoverLoading;
  }
  return libraryLoading;
}

export const DISCOVER_FILTERS: Array<{
  id: DiscoverSourceFilter;
  label: string;
}> = [
  { id: "all", label: "All" },
  { id: "reading", label: "Reading" },
  { id: "podcast", label: "Podcast" },
  { id: "audiobook", label: "Audiobook" },
];

export const EMPTY_SUBSCRIPTIONS: SourceSubscriptionItem[] = [];
export const EMPTY_DISCOVER_ITEMS: SourceDiscoverItem[] = [];
export const EMPTY_SHELF_ITEMS: SourceShelfItem[] = [];
export const EMPTY_DOWNLOAD_ITEMS: SourceDownloadItem[] = [];

export const parseSourceFilter = (value?: string): DiscoverSourceFilter => {
  if (value === "reading" || value === "podcast" || value === "audiobook") {
    return value;
  }
  return "all";
};

export const parseSourceTab = (value?: string): SourceTab =>
  value === "discover" ? "discover" : "library";

export const statusRank = (status: string) => {
  switch (status) {
    case "downloading":
      return 6;
    case "queued":
      return 5;
    case "completed":
      return 4;
    case "missing":
      return 3;
    case "failed":
      return 2;
    case "deleted":
      return 1;
    default:
      return 0;
  }
};

export const getDownloadTone = (status: string) => {
  if (status === "completed") return "text-action-primary-bg";
  if (status === "downloading" || status === "queued") return "text-action-info-bg";
  if (status === "failed" || status === "missing") return "text-action-destructive-bg";
  return "text-text-muted";
};

export const getSubscriptionLabel = (sub: SourceSubscriptionItem) => {
  if (isBuiltinLocalSource(sub.source_id)) {
    return `${sub.title} (local)`;
  }
  return sub.title;
};

export const formatSourceTypeLabel = (sourceType?: string) => {
  if (sourceType === "reading") return "Reading";
  if (sourceType === "podcast") return "Podcast";
  if (sourceType === "audiobook") return "Audiobook";
  return "Source";
};

export const formatModeLabel = (mode: string) => {
  switch (mode) {
    case "reading":
      return "Reading";
    case "sentence_study":
      return "Sentence Study";
    case "podcast_normal":
      return "Normal";
    case "podcast_intensive":
      return "Intensive";
    case "audiobook_casual":
      return "Casual";
    case "audiobook_timeline":
      return "Timeline";
    default:
      return mode.replace(/_/g, " ");
  }
};

export const getModeIcon = (mode: string) => {
  if (mode.startsWith("podcast")) return Radio;
  if (mode.startsWith("audiobook")) return Headphones;
  return BookOpen;
};

export const getCapabilityRank = (capability: string) => {
  if (capability === "native") return 2;
  if (capability === "derivable") return 1;
  return 0;
};

export const getPreferredDownloadMode = (
  item: SourceDownloadItem | SourceShelfItem,
  sourceType?: string,
) => {
  const capabilities = "mode_capabilities" in item ? item.mode_capabilities : {};
  const capabilityEntries = Object.entries(capabilities ?? {});
  const supportedModes = capabilityEntries
    .filter(([, capability]) => capability !== "unsupported")
    .map(([mode]) => mode);

  if (sourceType === "podcast") {
    return supportedModes.includes("podcast_normal")
      ? "podcast_normal"
      : supportedModes.includes("podcast_intensive")
        ? "podcast_intensive"
        : undefined;
  }

  if (sourceType === "audiobook") {
    return supportedModes.includes("audiobook_casual")
      ? "audiobook_casual"
      : supportedModes.includes("audiobook_timeline")
        ? "audiobook_timeline"
        : undefined;
  }

  return undefined;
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
  if (!value) {
    return "No local timestamp";
  }
  const ts = new Date(value);
  if (Number.isNaN(ts.getTime())) {
    return "No local timestamp";
  }
  return ts.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};
