import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { titleGlyph, withTone } from "./coverCard";
import type {
  CollectionId,
  ComicCatalogItem,
  EpubCatalogItem,
  EpubCatalogMeta,
  PodcastFeedItem,
  SourceSummaryResponse,
  SourceCard,
} from "./types";

export const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

export const buildEpubCoverMap = (
  catalogItems: EpubCatalogItem[],
): Record<string, string> => {
  const coverMap: Record<string, string> = {};
  for (const item of catalogItems) {
    if (!item || typeof item !== "object") continue;
    const key =
      typeof item.filename === "string" && item.filename.trim()
        ? item.filename.trim()
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : "";
    const thumb = resolveListCoverImageUrl({ thumbnail_url: item.thumbnail_url }) || "";
    if (key && thumb) {
      coverMap[key] = thumb;
    }
  }
  return coverMap;
};

export const buildEpubCatalogMetaMap = (
  catalogItems: EpubCatalogItem[],
): Record<string, EpubCatalogMeta> => {
  const metaMap: Record<string, EpubCatalogMeta> = {};
  for (const item of catalogItems) {
    if (!item || typeof item !== "object") continue;
    const filename =
      typeof item.filename === "string" && item.filename.trim()
        ? item.filename.trim()
        : "";
    const id =
      typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
    const coverImage =
      resolveListCoverImageUrl({ thumbnail_url: item.thumbnail_url }) || undefined;
    const meta: EpubCatalogMeta = {
      ...(coverImage ? { coverImage } : {}),
      indexStatus:
        typeof item.index_status === "string" ? item.index_status : null,
      sourceFormat:
        typeof item.source_format === "string" ? item.source_format : null,
    };
    if (filename) metaMap[filename] = meta;
    if (id) metaMap[id] = meta;
  }
  return metaMap;
};

export const buildPodcastSourceCards = (
  podcastFeeds: PodcastFeedItem[],
): SourceCard[] =>
  podcastFeeds.map((feed, index) => ({
    id: `podcast:feed:${feed.id}`,
    sourceType: "podcast" as const,
    itemId: String(feed.id),
    collectionId: "podcast" as const,
    title: safeTitle(feed.title, "Podcast"),
    subtitle: "Podcast channel",
    summary: feed.description || "进入来源后选择剧集，精听模式支持转录字幕。",
    stat:
      typeof feed.episode_count === "number"
        ? `${feed.episode_count} episodes`
        : "Subscribed",
    coverGlyph: titleGlyph(feed.title),
    coverTone: withTone(index + 1),
    coverImage: resolveListCoverImageUrl(feed),
  }));

export const buildComicSourceCards = (
  comicCatalog: ComicCatalogItem[] = [],
): SourceCard[] =>
  comicCatalog.map((item, index) => {
    const itemId = safeTitle(item.id || item.filename, `comic-${index}`);
    const format = safeTitle(item.format, "comic").toUpperCase();
    const pageCount = Number.isFinite(item.page_count) ? item.page_count || 0 : 0;
    const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
    const error = typeof metadata.error === "string" ? metadata.error.trim() : "";
    const problemLabel =
      typeof metadata.problem_label === "string" && metadata.problem_label.trim()
        ? metadata.problem_label.trim()
        : "Unreadable archive";
    const problemDetail =
      typeof metadata.problem_detail === "string" && metadata.problem_detail.trim()
        ? metadata.problem_detail.trim()
        : error;
    const isProblem = pageCount <= 0 || Boolean(error);

    return {
      id: `comic:${itemId}`,
      sourceType: "comic" as const,
      itemId,
      collectionId: "visual-reading" as const,
      title: safeTitle(item.title || item.filename, "Untitled comic"),
      subtitle: isProblem ? problemLabel : `${format} comic`,
      summary: isProblem
        ? problemDetail || "LumoraLingo found this file, but it cannot be opened as a readable Visual Reading comic."
        : "Image-based story with saved page progress.",
      stat: isProblem
        ? "Needs attention"
        : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`,
      coverGlyph: titleGlyph(item.title || item.filename),
      coverTone: withTone(index + 3),
      coverImage: resolveListCoverImageUrl(item),
      isProblem,
      problemLabel: isProblem ? problemLabel : undefined,
      problemDetail: problemDetail || undefined,
    };
  });

export const buildSourceSummaryPreviewSources = (
  summary: SourceSummaryResponse | null,
): Record<CollectionId, SourceCard[]> => {
  const result: Record<CollectionId, SourceCard[]> = {
    reading: [],
    podcast: [],
    audiobook: [],
    "visual-reading": [],
  };

  if (!summary?.collections) return result;

  for (const collectionId of Object.keys(result) as CollectionId[]) {
    const previews = summary.collections[collectionId]?.previews || [];
    result[collectionId] = previews.map((item, index) => {
      const isProblem = item.is_problem === true;
      return {
        id: item.id,
        sourceType: item.source_type,
        itemId: item.item_id,
        collectionId,
        title: safeTitle(item.title),
        subtitle: safeTitle(item.subtitle, COLLECTION_LABELS[collectionId]),
        summary: item.summary || COLLECTION_LABELS[collectionId],
        stat: item.stat || "Ready",
        coverGlyph: titleGlyph(item.title),
        coverTone: withTone(index),
        coverImage: resolveListCoverImageUrl(item),
        ...(item.source_type === "audiobook"
          ? {
              audiobookOrigin: item.audiobook_origin ?? "remote",
              audiobookAvailability:
                item.audiobook_availability ?? ["remote"],
            }
          : {}),
        ...(isProblem
          ? {
              isProblem: true,
              problemLabel: safeTitle(item.problem_label, "FAILED"),
              problemDetail: safeTitle(item.problem_detail, item.summary || ""),
            }
          : {}),
      };
    });
  }

  return result;
};

const COLLECTION_LABELS: Record<CollectionId, string> = {
  reading: "Reading source",
  podcast: "Podcast channel",
  audiobook: "Audiobook source",
  "visual-reading": "Visual reading",
};
