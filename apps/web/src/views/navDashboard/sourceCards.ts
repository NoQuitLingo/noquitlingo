import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import { titleGlyph, withTone } from "./coverCard";
import type {
  CollectionId,
  DownloadItem,
  EpubCatalogItem,
  EpubDetail,
  PodcastFeedItem,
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
    const thumb = resolveCoverImageUrl(item.thumbnail_url) || "";
    if (key && thumb) {
      coverMap[key] = thumb;
    }
  }
  return coverMap;
};

export const buildCollectionSources = ({
  downloads,
  epubCoverByItemId,
  epubDetails,
  podcastFeeds,
  shelfBySubscription,
  subscriptions,
}: {
  downloads: DownloadItem[];
  epubCoverByItemId: Record<string, string>;
  epubDetails: Record<string, EpubDetail>;
  podcastFeeds: PodcastFeedItem[];
  shelfBySubscription: Record<number, ShelfItem[]>;
  subscriptions: SubscriptionItem[];
}): Record<CollectionId, SourceCard[]> => {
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
          if (isBuiltinLocal) return true;
          const status = downloadStatusByItemId.get(item.item_db_id);
          return status === "completed";
        },
      );
      return shelf.map((item, itemIndex) => {
        const itemId = item.item_id;
        const detail = epubDetails[itemId];
        return {
          id: `epub:${sub.subscription_id}:${itemId}`,
          sourceType: "epub" as const,
          itemId,
          collectionId: "reading" as const,
          title: safeTitle(item.title),
          subtitle: safeTitle(sub.title, "EPUB source"),
          summary:
            item.summary ||
            "可在书内按章节选择文章，支持 Reading 与 Sentence Study。",
          stat: detail
            ? `${detail.studiedCount}/${Math.max(detail.chapterCount, 1)} active`
            : "Tap to load chapter stats",
          coverGlyph: titleGlyph(item.title),
          coverTone: withTone(subIndex + itemIndex),
          coverImage:
            resolveCoverImageUrl(item.cover_url) ||
            epubCoverByItemId[itemId] ||
            undefined,
          isBuiltinLocal,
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

  const podcastSources = podcastFeeds.map((feed, index) => ({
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
    coverImage: resolveCoverImageUrl(feed.image_url),
  }));

  const audiobookSources = subscriptions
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
        coverImage: resolveCoverImageUrl(item.cover_url),
      }));
    });

  return {
    reading: readingSources,
    podcast: podcastSources,
    audiobook: audiobookSources,
  };
};
