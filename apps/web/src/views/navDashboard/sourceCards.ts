import type { SourceShelfItem } from "@lumoralingo/api";

import { resolveListCoverImageUrl } from "../../utils/coverResource";
import { titleGlyph, withTone } from "./coverCard";
import type {
  CollectionId,
  ComicCatalogItem,
  PodcastFeedItem,
  SourceSummaryResponse,
  SourceCard,
} from "./types";

export const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

export const getReadingSourceCardId = (item: SourceShelfItem): string => {
  const sourceFormat = item.source_format?.trim().toLowerCase();
  return sourceFormat === "pdf"
    ? `pdf:${item.item_id}:0`
    : `epub:${item.item_id}`;
};

export const buildReadingSourceCards = (
  items: SourceShelfItem[],
): SourceCard[] =>
  items.map((item, index) => {
    const sourceFormat = item.source_format?.trim().toLowerCase();
    const sourceType = sourceFormat === "pdf" ? "pdf" : "epub";
    const indexStatus = item.index_status?.trim() || null;
    const sourceFormatLabel = sourceFormat?.toUpperCase() || "EPUB";
    const isProblem =
      indexStatus === "failed" ||
      indexStatus === "migration_blocked" ||
      indexStatus === "pending_materialization";
    const problemLabel =
      indexStatus === "migration_blocked"
        ? "Learning migration"
        : indexStatus === "pending_materialization"
          ? "Unsupported"
          : item.index_error?.toLowerCase().includes("drm")
            ? "DRM blocked"
            : "Conversion failed";
    const problemDetail =
      item.index_error?.trim() ||
      (indexStatus === "migration_blocked"
        ? "Saved reading and review positions are being migrated. Try again after indexing finishes."
        : indexStatus === "pending_materialization"
          ? `${sourceFormatLabel} reading is not ready yet.`
          : `${sourceFormatLabel} could not be indexed.`);
    const indexStat =
      indexStatus === "indexing"
        ? "Indexing"
        : indexStatus === "discovered" ||
            indexStatus === "queued" ||
            indexStatus === "pending"
          ? "Queued"
          : indexStatus === "too_many_units"
            ? "Too large"
            : indexStatus && indexStatus !== "indexed"
              ? "Not ready"
              : null;

    return {
      id: getReadingSourceCardId(item),
      sourceType,
      itemId: item.item_id,
      collectionId: "reading",
      title: safeTitle(item.title),
      subtitle: sourceType === "pdf" ? "PDF document" : "EPUB source",
      summary:
        item.summary ||
        (sourceType === "pdf" ? "PDF document" : "Reading source"),
      stat: isProblem ? problemLabel : indexStat || "Ready",
      coverGlyph: titleGlyph(item.title),
      coverTone: withTone(index),
      coverImage: resolveListCoverImageUrl(item),
      ...(isProblem
        ? {
            isProblem: true,
            problemLabel,
            problemDetail,
          }
        : {}),
    };
  });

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
    const pageCount = Number.isFinite(item.page_count)
      ? item.page_count || 0
      : 0;
    const metadata =
      item.metadata && typeof item.metadata === "object" ? item.metadata : {};
    const error =
      typeof metadata.error === "string" ? metadata.error.trim() : "";
    const problemLabel =
      typeof metadata.problem_label === "string" &&
      metadata.problem_label.trim()
        ? metadata.problem_label.trim()
        : "Unreadable archive";
    const problemDetail =
      typeof metadata.problem_detail === "string" &&
      metadata.problem_detail.trim()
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
        ? problemDetail ||
          "LumoraLingo found this file, but it cannot be opened as a readable Visual Reading comic."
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
              audiobookAvailability: item.audiobook_availability ?? ["remote"],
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
