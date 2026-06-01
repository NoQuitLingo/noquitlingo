import { getApiBaseUrl } from "../lib/platform-init";
import { mobileRoutes } from "../navigation/routes";
import { colorTokens, rgbaToken } from "../styles/tokens";

export type NavCollectionId =
  | "reading"
  | "podcast"
  | "audiobook"
  | "visual-reading";

export const PODCAST_SOURCE_ENTRY_PATH = mobileRoutes.podcastFromNavSource();

export const COLOR_TONES = [
  {
    base: rgbaToken(colorTokens.surface.subtleRgb, 0.16),
    orb: rgbaToken(colorTokens.surface.subtleRgb, 0.24),
  },
  {
    base: rgbaToken(colorTokens.status.infoRgb, 0.14),
    orb: rgbaToken(colorTokens.status.infoRgb, 0.22),
  },
  {
    base: rgbaToken(colorTokens.status.successRgb, 0.13),
    orb: rgbaToken(colorTokens.status.successRgb, 0.2),
  },
  {
    base: rgbaToken(colorTokens.status.warningRgb, 0.14),
    orb: rgbaToken(colorTokens.status.warningRgb, 0.22),
  },
  {
    base: rgbaToken(colorTokens.action.secondaryBgRgb, 0.15),
    orb: rgbaToken(colorTokens.action.secondaryBgRgb, 0.23),
  },
];

export const safeDate = (value?: string) => {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
};

export const safeTitle = (value?: string, fallback = "Untitled") => {
  const trimmed = (value || "").trim();
  return trimmed || fallback;
};

export const resolveAssetUrl = (value?: string | null) => {
  const trimmed = (value || "").trim();
  if (!trimmed) return undefined;
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    return trimmed;
  }
  const base = getApiBaseUrl().replace(/\/$/, "");
  if (!base) return trimmed;
  if (trimmed.startsWith("/")) {
    return `${base}${trimmed}`;
  }
  return `${base}/${trimmed}`;
};

export const isProtectedAssetUrl = (value?: string) => {
  if (!value) return false;
  return (
    value.includes("/api/content/asset") ||
    value.includes("/api/content/cover-asset")
  );
};

export const withAuthNonce = (uri: string) =>
  uri.includes("?") ? `${uri}&_auth=1` : `${uri}?_auth=1`;

export const buildImageSource = (uri: string) => ({ uri });

export const titleGlyph = (value?: string) => {
  const normalized = safeTitle(value, "EN");
  const parts = normalized.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return normalized.slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] || "E"}${parts[1][0] || "N"}`.toUpperCase();
};

export const withTone = (index: number) =>
  COLOR_TONES[index % COLOR_TONES.length];

export const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

export const interleave = <T>(groups: T[][]) => {
  const max = Math.max(0, ...groups.map((group) => group.length));
  const result: T[] = [];
  for (let i = 0; i < max; i += 1) {
    for (const group of groups) {
      if (group[i]) result.push(group[i]);
    }
  }
  return result;
};

export const buildRowItems = <T>(items: T[], minCount: number, offset = 0) => {
  if (items.length === 0) return [] as T[];
  const normalizedOffset = offset % items.length;
  const rotated = items
    .slice(normalizedOffset)
    .concat(items.slice(0, normalizedOffset));
  const result: T[] = [];
  while (result.length < minCount) {
    result.push(rotated[result.length % rotated.length]);
  }
  return result;
};

export const isNavFullyEmpty = (input: {
  continueItemsCount: number;
  collectionCounts: {
    reading: number;
    podcast: number;
    audiobook: number;
    "visual-reading": number;
  };
}) => {
  if (input.continueItemsCount > 0) return false;
  return (
    input.collectionCounts.reading === 0 &&
    input.collectionCounts.podcast === 0 &&
    input.collectionCounts.audiobook === 0 &&
    input.collectionCounts["visual-reading"] === 0
  );
};

export const getNoHistoryPrimaryPath = (sourceType: NavCollectionId) => {
  if (sourceType === "reading") return "/reading";
  if (sourceType === "podcast") return PODCAST_SOURCE_ENTRY_PATH;
  if (sourceType === "audiobook") return mobileRoutes.audiobookLibrary();
  return mobileRoutes.visualReadingLibrary();
};
