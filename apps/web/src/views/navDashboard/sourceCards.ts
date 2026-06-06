import {
  resolveListCoverImageUrl,
  type CoverLike,
} from "../../utils/coverResource";
import { titleGlyph, withTone } from "./coverCard";
import type {
  CollectionId,
  ComicCatalogItem,
  DownloadItem,
  EpubCatalogItem,
  EpubCatalogMeta,
  EpubDetail,
  PodcastFeedItem,
  SourceSummaryResponse,
  ShelfItem,
  SourceCard,
  SubscriptionItem,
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

const canOpenReadingShelfItem = (item: ShelfItem) => {
  const capabilities = item.mode_capabilities;
  if (!capabilities || typeof capabilities !== "object") return true;
  const hasReadingCaps = "reading" in capabilities || "sentence_study" in capabilities;
  if (!hasReadingCaps) return true;
  return (
    capabilities.reading !== "unsupported" ||
    capabilities.sentence_study !== "unsupported"
  );
};

export const buildReadingSourceCards = ({
  downloads,
  epubCatalogMetaByItemId = {},
  epubCoverByItemId,
  epubDetails,
  shelfBySubscription,
  subscriptions,
}: {
  downloads: DownloadItem[];
  epubCatalogMetaByItemId?: Record<string, EpubCatalogMeta>;
  epubCoverByItemId: Record<string, string>;
  epubDetails: Record<string, EpubDetail>;
  shelfBySubscription: Record<number, ShelfItem[]>;
  subscriptions: SubscriptionItem[];
}): SourceCard[] => {
  const downloadStatusByItemId = new Map<number, string>();
  for (const item of downloads) {
    if (
      typeof item.item_db_id === "number" &&
      typeof item.status === "string" &&
      item.status.trim()
    ) {
      downloadStatusByItemId.set(item.item_db_id, item.status.trim());
    }
  }

  const readingCandidates = subscriptions
    .filter((sub) => sub.source_type === "reading")
    .flatMap((sub, subIndex) => {
      const isBuiltinLocal = sub.source_id.startsWith("builtin:");
      const shelf = (shelfBySubscription[sub.subscription_id] || []).filter(
        (item) => {
          if (!canOpenReadingShelfItem(item)) return false;
          if (isBuiltinLocal) return true;
          const status = downloadStatusByItemId.get(item.item_db_id);
          return status === "completed";
        },
      );
      return shelf.map((item, itemIndex) => {
        const itemId = item.item_id;
        const detail = epubDetails[itemId];
        const catalogMeta = epubCatalogMetaByItemId[itemId];
        const failedConversion = catalogMeta?.indexStatus === "failed";
        const sourceFormat = safeTitle(catalogMeta?.sourceFormat, "")
          .trim()
          .toUpperCase();
        const failureLabel =
          failedConversion && sourceFormat && sourceFormat !== "EPUB"
            ? `${sourceFormat} conversion failed`
            : "Conversion failed";
        const failureSummary =
          failedConversion && sourceFormat && sourceFormat !== "EPUB"
            ? `${failureLabel}. Import a DRM-free EPUB instead.`
            : "This local book couldn't be indexed. Import a valid DRM-free EPUB instead.";
        return {
          id: `epub:${sub.subscription_id}:${itemId}`,
          sourceType: "epub" as const,
          itemId,
          collectionId: "reading" as const,
          title: safeTitle(item.title),
          subtitle: safeTitle(sub.title, "EPUB source"),
          summary: failedConversion
            ? failureSummary
            : item.summary ||
              "可在书内按章节选择文章，支持 Reading 与 Sentence Study。",
          stat: failedConversion
            ? "Conversion failed"
            : detail
              ? `${detail.studiedCount}/${Math.max(detail.chapterCount, 1)} active`
              : "Tap to load chapter stats",
          coverGlyph: titleGlyph(item.title),
          coverTone: withTone(subIndex + itemIndex),
          coverImage:
            resolveListCoverImageUrl({
              cover: item.cover,
              thumbnail_url: (item as CoverLike).thumbnail_url,
              cover_url: item.cover_url,
            }) ||
            catalogMeta?.coverImage ||
            epubCoverByItemId[itemId] ||
            undefined,
          isBuiltinLocal,
          ...(failedConversion
            ? {
                isProblem: true,
                problemLabel: "Conversion failed",
                problemDetail: failureSummary,
              }
            : {}),
        };
      });
    });

  const readingByItemId = new Map<
    string,
    SourceCard & { isBuiltinLocal: boolean }
  >();
  for (const candidate of readingCandidates) {
    const existing = readingByItemId.get(candidate.itemId);
    if (!existing) {
      readingByItemId.set(candidate.itemId, candidate);
      continue;
    }

    const existingScore =
      (existing.coverImage ? 2 : 0) + (existing.isBuiltinLocal ? 1 : 0);
    const candidateScore =
      (candidate.coverImage ? 2 : 0) + (candidate.isBuiltinLocal ? 1 : 0);
    if (candidateScore > existingScore) {
      readingByItemId.set(candidate.itemId, candidate);
    }
  }
  const readingSources = Array.from(readingByItemId.values()).map(
    ({ isBuiltinLocal: _isBuiltinLocal, ...source }) => source,
  );

  return readingSources;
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

export const buildAudiobookSourceCards = ({
  shelfBySubscription,
  subscriptions,
}: {
  shelfBySubscription: Record<number, ShelfItem[]>;
  subscriptions: SubscriptionItem[];
}): SourceCard[] =>
  subscriptions
    .filter((sub) => sub.source_type === "audiobook")
    .flatMap((sub, subIndex) => {
      const shelf = shelfBySubscription[sub.subscription_id] || [];
      return shelf.map((item, itemIndex) => ({
        id: `audiobook:${sub.subscription_id}:${item.item_id}`,
        sourceType: "audiobook" as const,
        itemId: item.item_id,
        collectionId: "audiobook" as const,
        title: safeTitle(item.title),
        subtitle: safeTitle(sub.title, "Audiobook"),
        summary: item.summary || "有字幕可直接时间轴精听，缺字幕可补生成。",
        stat: "Ready",
        coverGlyph: titleGlyph(item.title),
        coverTone: withTone(subIndex + itemIndex + 2),
        coverImage: resolveListCoverImageUrl(item),
      }));
    });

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

export const buildCollectionSources = ({
  comicCatalog,
  downloads,
  epubCatalogMetaByItemId = {},
  epubCoverByItemId,
  epubDetails,
  podcastFeeds,
  shelfBySubscription,
  subscriptions,
}: {
  comicCatalog?: ComicCatalogItem[];
  downloads: DownloadItem[];
  epubCatalogMetaByItemId?: Record<string, EpubCatalogMeta>;
  epubCoverByItemId: Record<string, string>;
  epubDetails: Record<string, EpubDetail>;
  podcastFeeds: PodcastFeedItem[];
  shelfBySubscription: Record<number, ShelfItem[]>;
  subscriptions: SubscriptionItem[];
}): Record<CollectionId, SourceCard[]> => {
  const readingSources = buildReadingSourceCards({
    downloads,
    epubCatalogMetaByItemId,
    epubCoverByItemId,
    epubDetails,
    shelfBySubscription,
    subscriptions,
  });
  const podcastSources = buildPodcastSourceCards(podcastFeeds);
  const audiobookSources = buildAudiobookSourceCards({
    shelfBySubscription,
    subscriptions,
  });
  const comicSources = buildComicSourceCards(comicCatalog || []);

  return {
    reading: readingSources,
    podcast: podcastSources,
    audiobook: audiobookSources,
    "visual-reading": comicSources,
  };
};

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
