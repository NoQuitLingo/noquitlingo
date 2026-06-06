import {
  canOpenSentenceStudySourceMode,
  getContinueDisplayText,
} from "@lumoralingo/shared";
import {
  type ItunesSearchResult,
  type PodcastFeed,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSummaryResponse,
  type SourceSubscriptionItem,
} from "@lumoralingo/api";
import {
  BookOpen,
  Headphones,
  Play,
  Radio,
  Subtitles,
  Target,
} from "lucide-react-native";

import {
  interleave,
  isBuiltinLocalSource,
  safeTitle,
  titleGlyph,
} from "../../utils/navHelpers";
import {
  type CollectionId,
  type ComicCatalogItem,
  type ContinueApiItem,
  type ContinueItem,
  type DashboardView,
  type DiscoverMarqueeItem,
  type DiscoverRailData,
  type EpubDetail,
  type LearningMode,
  type SourceCard,
} from "./navTypes";
import { resolveSourceListCoverUrl } from "../sources/sourceCoverUrl";
import { resolvePodcastArtworkImageUrl } from "../podcast/podcastHomeHelpers";

export type AssetUrlResolver = (value?: string | null) => string | undefined;

export type BuildCollectionSourcesInput = {
  downloads: SourceDownloadItem[];
  subscriptions: SourceSubscriptionItem[];
  shelfBySubscription: Record<number, SourceShelfItem[]>;
  podcastFeeds: PodcastFeed[];
  comicCatalogItems: ComicCatalogItem[];
  epubCoverByItemId: Record<string, string>;
  epubCatalogMetaByItemId: Record<
    string,
    {
      coverImage?: string;
      indexStatus?: string | null;
      sourceFormat?: string | null;
    }
  >;
  epubDetails: Record<string, EpubDetail>;
  assetUrlResolver: AssetUrlResolver;
};

const COLLECTION_LABELS: Record<CollectionId, string> = {
  reading: "Reading source",
  podcast: "Podcast channel",
  audiobook: "Audiobook source",
  "visual-reading": "Visual reading",
};

function canOpenReadingShelfItem(item: SourceShelfItem) {
  const capabilities = item.mode_capabilities || {};
  const reading = capabilities.reading;
  const sentenceStudy = capabilities.sentence_study;
  if (reading === undefined && sentenceStudy === undefined) {
    return true;
  }
  return reading !== "unsupported" || sentenceStudy !== "unsupported";
}

function resolveShelfCoverImage(
  item: SourceShelfItem,
  assetUrlResolver: AssetUrlResolver,
) {
  return resolveSourceListCoverUrl(item, assetUrlResolver);
}

export function buildCollectionSources({
  assetUrlResolver,
  downloads,
  comicCatalogItems,
  epubCatalogMetaByItemId,
  epubCoverByItemId,
  epubDetails,
  podcastFeeds,
  shelfBySubscription,
  subscriptions,
}: BuildCollectionSourcesInput): Record<CollectionId, SourceCard[]> {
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
      const isBuiltinLocal = isBuiltinLocalSource(sub.source_id);
      const shelf = (shelfBySubscription[sub.subscription_id] || []).filter(
        (item) => {
          if (!canOpenReadingShelfItem(item)) return false;
          if (isBuiltinLocal) return true;
          const status = downloadStatusByItemId.get(item.item_db_id);
          return status === "completed";
        },
      );
      return shelf.map((item, itemIndex) => {
        const detail = epubDetails[item.item_id];
        const catalogMeta = epubCatalogMetaByItemId[item.item_id];
        const failedConversion = catalogMeta?.indexStatus === "failed";
        const sourceFormat = safeTitle(catalogMeta?.sourceFormat || undefined, "")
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
        const shelfCover = resolveShelfCoverImage(item, assetUrlResolver);
        return {
          id: `epub:${sub.subscription_id}:${item.item_id}`,
          sourceType: "epub" as const,
          itemId: item.item_id,
          collectionId: "reading" as const,
          title: safeTitle(item.title),
          subtitle: safeTitle(sub.title, "EPUB source"),
          summary: failedConversion
            ? failureSummary
            : item.summary ||
              "Open chapter lists first, then choose reading or sentence study.",
          stat: failedConversion
            ? "Conversion failed"
            : detail
              ? `${detail.studiedCount}/${Math.max(detail.chapterCount, 1)} active`
              : "Tap to load chapter stats",
          coverGlyph: titleGlyph(item.title),
          coverImage:
            shelfCover ||
            catalogMeta?.coverImage ||
            epubCoverByItemId[item.item_id] ||
            undefined,
          toneIndex: subIndex + itemIndex,
          isBuiltinLocal,
          ...(failedConversion
            ? {
                isProblem: true,
                problemTitle: "Conversion failed",
                problemText: failureSummary,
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

  const podcastSources = podcastFeeds.map((feed, index) => ({
    id: `podcast:feed:${feed.id}`,
    sourceType: "podcast" as const,
    itemId: String(feed.id),
    collectionId: "podcast" as const,
    title: safeTitle(feed.title, "Podcast"),
    subtitle: "Podcast channel",
    summary:
      feed.description ||
      "Enter the source and pick episodes for normal or intensive practice.",
    stat:
      typeof feed.episode_count === "number"
        ? `${feed.episode_count} episodes`
        : "Subscribed",
    coverGlyph: titleGlyph(feed.title),
    coverImage: assetUrlResolver(resolvePodcastArtworkImageUrl(feed)) || undefined,
    toneIndex: index + 1,
  }));

  const audiobookSources = subscriptions
    .filter((sub) => sub.source_type === "audiobook")
    .flatMap((sub, subIndex) => {
      const shelf = shelfBySubscription[sub.subscription_id] || [];
      return shelf.map((item, itemIndex) => {
        const shelfCover = resolveShelfCoverImage(item, assetUrlResolver);
        return {
          id: `audiobook:${sub.subscription_id}:${item.item_id}`,
          sourceType: "audiobook" as const,
          itemId: item.item_id,
          collectionId: "audiobook" as const,
          title: safeTitle(item.title),
          subtitle: safeTitle(sub.title, "Audiobook"),
          summary:
            item.summary || "Use casual listening or timeline subtitle intensive mode.",
          stat: "Ready",
          coverGlyph: titleGlyph(item.title),
          coverImage: shelfCover || assetUrlResolver(sub.cover_url) || undefined,
          toneIndex: subIndex + itemIndex + 2,
        };
      });
    });

  const visualReadingSources: SourceCard[] = comicCatalogItems
    .map((item, index): SourceCard | null => {
      const itemId = safeTitle(item.id || item.filename, "");
      if (!itemId) return null;

      const pageCount = Number(item.page_count || 0);
      const format = safeTitle(item.format, "zip").toUpperCase();
      const metadata = item.metadata && typeof item.metadata === "object" ? item.metadata : {};
      const problemLabel =
        typeof metadata.problem_label === "string" && metadata.problem_label.trim()
          ? metadata.problem_label.trim()
          : "Unreadable archive";
      const problemDetail =
        typeof metadata.problem_detail === "string" && metadata.problem_detail.trim()
          ? metadata.problem_detail.trim()
          : undefined;
      const problemText =
        problemDetail || (typeof metadata.error === "string"
          ? metadata.error
          : undefined);
      const isProblem = pageCount <= 0 || Boolean(problemText);

      return {
        id: `comic:${itemId}`,
        sourceType: "comic" as const,
        itemId,
        collectionId: "visual-reading" as const,
        title: safeTitle(item.title || item.filename, "Untitled comic"),
        subtitle: isProblem ? problemLabel : `${format} comic`,
        summary: isProblem
          ? problemText || "LumoraLingo found this archive, but it has no readable image pages."
          : "Image-based stories and comics with saved page progress.",
        stat: isProblem
          ? problemLabel
          : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`,
        coverGlyph: titleGlyph(item.title || item.filename),
        coverImage: assetUrlResolver(item.thumbnail_url) || undefined,
        toneIndex: index + 3,
        isProblem,
        problemTitle: isProblem ? problemLabel : undefined,
        problemText,
      };
    })
    .filter((item): item is SourceCard => Boolean(item));

  return {
    reading: readingSources,
    podcast: podcastSources,
    audiobook: audiobookSources,
    "visual-reading": visualReadingSources,
  };
}

export function buildSourceSummaryPreviewSources({
  assetUrlResolver,
  summary,
}: {
  assetUrlResolver: AssetUrlResolver;
  summary: SourceSummaryResponse | null | undefined;
}): Record<CollectionId, SourceCard[]> {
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
      const isProblem = Boolean(item.is_problem);
      return {
        id: item.id,
        sourceType: item.source_type,
        itemId: item.item_id,
        collectionId,
        title: safeTitle(item.title),
        subtitle: safeTitle(
          item.subtitle || undefined,
          COLLECTION_LABELS[collectionId],
        ),
        summary: item.summary || COLLECTION_LABELS[collectionId],
        stat: item.stat || "Ready",
        coverGlyph: titleGlyph(item.title),
        coverImage:
          resolveSourceListCoverUrl(item, assetUrlResolver) || undefined,
        toneIndex: index,
        ...(isProblem
          ? {
              isProblem: true,
              problemTitle: item.problem_label || undefined,
              problemText: item.problem_detail || item.summary || undefined,
            }
          : {}),
      };
    });
  }

  return result;
}

export function shouldShowSourceLoadingState({
  activeSource,
  hasFullSourceData,
  hasSourceDataError = false,
  isSourceDataLoading,
  view,
}: {
  activeSource: SourceCard | null;
  hasFullSourceData: boolean;
  hasSourceDataError?: boolean;
  isSourceDataLoading: boolean;
  view: DashboardView;
}): boolean {
  return (
    view === "source" &&
    !activeSource &&
    !hasSourceDataError &&
    (isSourceDataLoading || !hasFullSourceData)
  );
}

export function buildContinueItems({
  assetUrlResolver,
  continueRecords,
}: {
  continueRecords: ContinueApiItem[];
  assetUrlResolver: AssetUrlResolver;
}): ContinueItem[] {
  return continueRecords.map((record) => {
    let icon = Target;
    if (record.mode === "podcast_normal") icon = Radio;
    else if (record.mode === "podcast_intensive") icon = Subtitles;
    else if (record.mode === "audiobook_timeline") icon = Subtitles;
    else if (record.mode === "audiobook_casual") icon = Headphones;
    else if (record.mode === "reading" || record.mode === "visual_reading") {
      icon = BookOpen;
    }

    const typeLabel =
      record.source_type === "epub"
        ? "Reading"
        : record.source_type === "podcast"
          ? "Podcast"
          : record.source_type === "comic"
            ? "Visual Reading"
            : "Audiobook";

    const defaultModeBadge =
      record.mode === "sentence_study"
        ? "Sentence"
        : record.mode === "podcast_intensive"
          ? "Intensive"
          : record.mode === "audiobook_timeline"
            ? "Timeline"
            : record.mode === "audiobook_casual"
              ? "Casual"
              : record.mode === "visual_reading"
                ? "Comic"
                : undefined;

    const isNormalPodcast =
      record.source_type === "podcast" && record.mode === "podcast_normal";
    const modeBadge = isNormalPodcast
      ? record.playback_mode === "playlist"
        ? "PLAYLIST"
        : record.playback_mode === "channel"
          ? "CHANNEL"
        : record.playback_mode === "single"
          ? "SINGLE"
          : defaultModeBadge
      : defaultModeBadge;

    let chapterBadge: string | undefined;
    if (record.source_type === "epub" && typeof record.source_id === "string") {
      const parts = record.source_id.split(":");
      if (parts.length >= 3) {
        const rawIndex = Number(parts[2]);
        if (Number.isFinite(rawIndex) && rawIndex >= 0) {
          chapterBadge = `Ch ${Math.floor(rawIndex) + 1}`;
        }
      }
    }

    const displayText = getContinueDisplayText(record);
    const subtitle =
      isNormalPodcast &&
      (record.playback_mode === "playlist" || record.playback_mode === "channel") &&
      record.next_episode_title
        ? `Next: ${record.next_episode_title}`
        : displayText.subtitle;

    return {
      id: record.id,
      title: displayText.title,
      type: typeLabel,
      subtitle,
      modeBadge,
      chapterBadge,
      ...(typeof record.progress_percent === "number"
        ? {
            progress: Math.max(0, Math.min(100, record.progress_percent)),
          }
        : {}),
      coverGlyph: titleGlyph(record.title),
      coverImage: assetUrlResolver(record.cover_image_url) || undefined,
      path: record.path,
      icon,
      sourceCollectionId: record.source_collection_id,
      sourceId: record.source_card_id,
    };
  });
}

export type BuildDiscoverMarqueeItemsInput = {
  discoverRail?: DiscoverRailData;
  subscribedDiscoverSourceIds: Set<string>;
  subscribedNow: Record<string, boolean>;
  assetUrlResolver: AssetUrlResolver;
};

export function buildDiscoverMarqueeItems({
  assetUrlResolver,
  discoverRail,
  subscribedDiscoverSourceIds,
  subscribedNow,
}: BuildDiscoverMarqueeItemsInput): DiscoverMarqueeItem[] {
  const reading: DiscoverMarqueeItem[] = (
    discoverRail?.readingSources || []
  ).map((item) => {
    const key = `discover:${item.source_id}`;
    return {
      key,
      sourceType: "reading" as const,
      title: safeTitle(item.title),
      subtitle: "Reading source",
      summary:
        item.summary || "Pick a source and start immersive reading sessions.",
      coverImage: resolveSourceListCoverUrl(item, assetUrlResolver) || undefined,
      meta: item.supports?.slice(0, 2).join(" · ") || "Reading",
      supports: item.supports,
      isSubscribed:
        subscribedDiscoverSourceIds.has(item.source_id) || Boolean(subscribedNow[key]),
      payload: {
        kind: "discover" as const,
        item,
      },
    };
  });

  const audiobook: DiscoverMarqueeItem[] = (
    discoverRail?.audiobookSources || []
  ).map((item) => {
    const key = `discover:${item.source_id}`;
    return {
      key,
      sourceType: "audiobook" as const,
      title: safeTitle(item.title),
      subtitle: "Audiobook source",
      summary:
        item.summary || "Narrated books with timeline subtitle study when available.",
      coverImage: resolveSourceListCoverUrl(item, assetUrlResolver) || undefined,
      meta: item.supports?.slice(0, 2).join(" · ") || "Audiobook",
      supports: item.supports,
      isSubscribed:
        subscribedDiscoverSourceIds.has(item.source_id) || Boolean(subscribedNow[key]),
      payload: {
        kind: "discover" as const,
        item,
      },
    };
  });

  const podcasts: DiscoverMarqueeItem[] = (
    discoverRail?.podcastSources || []
  ).map((item: ItunesSearchResult, index) => {
    const key = `podcast:${item.itunes_id || item.title || index}`;
    return {
      key,
      sourceType: "podcast" as const,
      title: safeTitle(item.title, "Podcast"),
      subtitle: safeTitle(item.author, "Podcast channel"),
      summary: item.genre
        ? `Trending in ${item.genre}.`
        : "Popular podcasts to kick off listening practice.",
      coverImage: assetUrlResolver(item.artwork_url) || undefined,
      meta:
        typeof item.episode_count === "number" && item.episode_count > 0
          ? `${item.episode_count} episodes`
          : "Trending",
      isSubscribed: Boolean(item.is_subscribed) || Boolean(subscribedNow[key]),
      payload: {
        kind: "podcast" as const,
        item,
      },
    };
  });

  return interleave([reading, podcasts, audiobook]);
}

export type BuildSourceModesInput = {
  activeSource: SourceCard | null;
  epubDetails: Record<string, EpubDetail>;
};

export function buildSourceModes({
  activeSource,
  epubDetails,
}: BuildSourceModesInput): LearningMode[] {
  if (!activeSource) return [];

  if (activeSource.sourceType === "epub") {
    if (activeSource.isProblem) return [];
    const detail = epubDetails[activeSource.itemId];
    const canOpenSentenceStudy = canOpenSentenceStudySourceMode(detail);
    return [
      {
        id: "reading",
        title: "Immersive Reading",
        description: "Open the chapter list, then enter reading mode.",
        path: `/reading?book_id=${encodeURIComponent(activeSource.itemId)}`,
        icon: BookOpen,
      },
      ...(canOpenSentenceStudy
        ? [
            {
              id: "sentence-study",
              title: "Sentence Mastery",
              description: "Open chapter list and study sentence by sentence.",
              path: `/sentence-study?book_id=${encodeURIComponent(activeSource.itemId)}`,
              icon: Target,
            },
          ]
        : []),
      ...(detail?.resumeStudySourceId
        ? [
            {
              id: "resume-last",
              title: "Resume Last Chapter",
              description: "Jump directly to your latest studied chapter.",
              path: `/sentence-study?source_id=${encodeURIComponent(detail.resumeStudySourceId)}`,
              icon: Play,
            },
          ]
        : []),
    ];
  }

  if (activeSource.sourceType === "podcast") {
    return [
      {
        id: "channel-feed",
        title: "Channel Feed",
        description: "Enter the source channel and pick episodes.",
        path: `/podcast/feed/${activeSource.itemId}`,
        icon: Radio,
      },
      {
        id: "intensive-listening",
        title: "Interactive Transcript",
        description: "Use intensive listening with transcript workflow.",
        path: `/podcast/feed/${activeSource.itemId}`,
        icon: Subtitles,
      },
    ];
  }

  if (activeSource.sourceType === "comic") {
    if (activeSource.isProblem) return [];
    return [
      {
        id: "visual-reader",
        title: "Visual Reader",
        description: "Open the native image-page reader and keep page progress synced.",
        path: `/comic/${encodeURIComponent(activeSource.itemId)}`,
        icon: BookOpen,
      },
    ];
  }

  return [
    {
      id: "audiobook-player",
      title: "Casual Listening",
      description: "Open audiobook playback by chapter.",
      path: `/audiobook/${encodeURIComponent(activeSource.itemId)}`,
      icon: Headphones,
    },
    {
      id: "timeline-study",
      title: "Timeline Subtitle Study",
      description: "Open timeline intensive subtitle player.",
      path: `/player/audiobook/${encodeURIComponent(activeSource.itemId)}`,
      icon: Subtitles,
    },
  ];
}
