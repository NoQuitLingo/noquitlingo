import {
  applyEpubNextChapterHandoff,
  canOpenSentenceStudySourceMode,
  getContinueDisplayText,
  groupEpubContinueItems,
} from "@lumoralingo/shared";
import { type PodcastFeed, type SourceSummaryResponse } from "@lumoralingo/api";
import {
  BookOpen,
  FileText,
  Headphones,
  Play,
  Radio,
  Subtitles,
  Target,
} from "lucide-react-native";

import { safeTitle, titleGlyph } from "../../utils/navHelpers";
import {
  type CollectionId,
  type ComicCatalogItem,
  type ContinueApiItem,
  type ContinueItem,
  type DashboardView,
  type EpubDetail,
  type LearningMode,
  type SourceCard,
} from "./navTypes";
import { resolveSourceListCoverUrl } from "../sources/sourceCoverUrl";
import { resolvePodcastArtworkImageUrl } from "../podcast/podcastHomeHelpers";

export type AssetUrlResolver = (value?: string | null) => string | undefined;

export type BuildCollectionSourcesInput = {
  podcastFeeds: PodcastFeed[];
  comicCatalogItems: ComicCatalogItem[];
  pdfCatalogItems: ComicCatalogItem[];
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

export function buildCollectionSources({
  assetUrlResolver,
  comicCatalogItems,
  pdfCatalogItems,
  podcastFeeds,
}: BuildCollectionSourcesInput): Record<CollectionId, SourceCard[]> {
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
    coverImage:
      assetUrlResolver(resolvePodcastArtworkImageUrl(feed)) || undefined,
    toneIndex: index + 1,
  }));

  const visualReadingSources: SourceCard[] = comicCatalogItems
    .map((item, index): SourceCard | null => {
      const itemId = safeTitle(item.id || item.filename, "");
      if (!itemId) return null;

      const pageCount = Number(item.page_count || 0);
      const format = safeTitle(item.format, "zip").toUpperCase();
      const metadata =
        item.metadata && typeof item.metadata === "object" ? item.metadata : {};
      const problemLabel =
        typeof metadata.problem_label === "string" &&
        metadata.problem_label.trim()
          ? metadata.problem_label.trim()
          : "Unreadable archive";
      const problemDetail =
        typeof metadata.problem_detail === "string" &&
        metadata.problem_detail.trim()
          ? metadata.problem_detail.trim()
          : undefined;
      const problemText =
        problemDetail ||
        (typeof metadata.error === "string" ? metadata.error : undefined);
      const isProblem = pageCount <= 0 || Boolean(problemText);

      return {
        id: `comic:${itemId}`,
        sourceType: "comic" as const,
        itemId,
        collectionId: "visual-reading" as const,
        title: safeTitle(item.title || item.filename, "Untitled comic"),
        subtitle: isProblem ? problemLabel : `${format} comic`,
        summary: isProblem
          ? problemText ||
            "LumoraLingo found this archive, but it has no readable image pages."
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

  const pdfSources: SourceCard[] = pdfCatalogItems
    .map((item, index): SourceCard | null => {
      const itemId = safeTitle(item.id || item.filename, "");
      if (!itemId) return null;

      const pageCount = Number(item.page_count || 0);
      const metadata =
        item.metadata && typeof item.metadata === "object" ? item.metadata : {};
      const problemLabel =
        typeof metadata.problem_label === "string" &&
        metadata.problem_label.trim()
          ? metadata.problem_label.trim()
          : "Unreadable PDF";
      const problemDetail =
        typeof metadata.problem_detail === "string" &&
        metadata.problem_detail.trim()
          ? metadata.problem_detail.trim()
          : undefined;
      const problemText =
        problemDetail ||
        (typeof metadata.error === "string" ? metadata.error : undefined);
      const isProblem = pageCount <= 0 || Boolean(problemText);

      return {
        id: `pdf:${itemId}`,
        sourceType: "pdf" as const,
        itemId,
        collectionId: "visual-reading" as const,
        title: safeTitle(item.title || item.filename, "Untitled PDF"),
        subtitle: isProblem ? problemLabel : "PDF document",
        summary: isProblem
          ? problemText ||
            "LumoraLingo found this PDF, but it has no readable pages."
          : "PDF pages with saved reading progress and OCR lookup.",
        stat: isProblem
          ? problemLabel
          : `${pageCount} ${pageCount === 1 ? "page" : "pages"}`,
        coverGlyph: titleGlyph(item.title || item.filename),
        coverImage: assetUrlResolver(item.thumbnail_url) || undefined,
        toneIndex: index + comicCatalogItems.length + 3,
        isProblem,
        problemTitle: isProblem ? problemLabel : undefined,
        problemText,
      };
    })
    .filter((item): item is SourceCard => Boolean(item));

  return {
    reading: [],
    podcast: podcastSources,
    audiobook: [],
    "visual-reading": [...visualReadingSources, ...pdfSources],
  };
}

export function buildSourceSummaryPreviewSources({
  assetUrlResolver,
  epubDetails = {},
  summary,
}: {
  assetUrlResolver: AssetUrlResolver;
  epubDetails?: Record<string, EpubDetail>;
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
    previews.forEach((item, index) => {
      const targetCollectionId: CollectionId =
        item.source_type === "pdf" ? "visual-reading" : collectionId;
      const isProblem = Boolean(item.is_problem);
      const epubDetail =
        item.source_type === "epub" ? epubDetails[item.item_id] : undefined;
      const activityStat =
        epubDetail && !epubDetail.loading && epubDetail.chapterCount > 0
          ? `${epubDetail.studiedCount}/${epubDetail.chapterCount} active`
          : null;
      result[targetCollectionId].push({
        id: item.id,
        sourceType: item.source_type,
        itemId: item.item_id,
        collectionId: targetCollectionId,
        title: safeTitle(item.title),
        subtitle: safeTitle(
          item.subtitle || undefined,
          COLLECTION_LABELS[targetCollectionId],
        ),
        summary: item.summary || COLLECTION_LABELS[targetCollectionId],
        stat: !isProblem && activityStat ? activityStat : item.stat || "Ready",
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
      });
    });
  }

  return result;
}

export function buildMobileCollectionCounts(
  summary: SourceSummaryResponse | null | undefined,
): Record<CollectionId, number> {
  const counts: Record<CollectionId, number> = {
    reading: summary?.collections?.reading?.count || 0,
    podcast: summary?.collections?.podcast?.count || 0,
    audiobook: summary?.collections?.audiobook?.count || 0,
    "visual-reading": summary?.collections?.["visual-reading"]?.count || 0,
  };
  const pdfPreviewCount =
    summary?.collections?.reading?.previews?.filter(
      (item) => item.source_type === "pdf",
    ).length || 0;
  if (pdfPreviewCount > 0) {
    counts.reading = Math.max(0, counts.reading - pdfPreviewCount);
    counts["visual-reading"] += pdfPreviewCount;
  }
  return counts;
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

export function shouldRefreshContinueForProgressSource(
  sourceType?: string | null,
) {
  return (
    sourceType === "epub" ||
    sourceType === "podcast" ||
    sourceType === "comic" ||
    sourceType === "pdf"
  );
}

export function buildContinueItems({
  assetUrlResolver,
  continueRecords,
}: {
  continueRecords: ContinueApiItem[];
  assetUrlResolver: AssetUrlResolver;
}): ContinueItem[] {
  const items = continueRecords.map((record) => {
    let icon = Target;
    if (record.mode === "podcast_normal") icon = Radio;
    else if (record.mode === "podcast_intensive") icon = Subtitles;
    else if (record.mode === "audiobook_timeline") icon = Subtitles;
    else if (record.mode === "audiobook_casual") icon = Headphones;
    else if (record.source_type === "pdf") icon = FileText;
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
            : record.source_type === "pdf"
              ? "PDF"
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
              : record.source_type === "comic" &&
                  record.mode === "visual_reading"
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
      (record.playback_mode === "playlist" ||
        record.playback_mode === "channel") &&
      record.next_episode_title
        ? `Next: ${record.next_episode_title}`
        : displayText.subtitle;

    const nextItem: ContinueItem = {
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

    return applyEpubNextChapterHandoff(record, nextItem);
  });

  return groupEpubContinueItems(continueRecords, items);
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
    const resumePath = detail?.resumeStudySourceId
      ? `/sentence-study?source_id=${encodeURIComponent(detail.resumeStudySourceId)}`
      : detail?.resumeSourceId
        ? `/reading?source_id=${encodeURIComponent(detail.resumeSourceId)}`
        : null;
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
      ...(resumePath
        ? [
            {
              id: "resume-last",
              title: "Resume Last Chapter",
              description: "Jump directly to your latest unfinished chapter.",
              path: resumePath,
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
        description:
          "Open the native image-page reader and keep page progress synced.",
        path: `/comic/${encodeURIComponent(activeSource.itemId)}`,
        icon: BookOpen,
      },
    ];
  }

  if (activeSource.sourceType === "pdf") {
    if (activeSource.isProblem) return [];
    return [
      {
        id: "pdf-reader",
        title: "PDF Reader",
        description:
          "Open the native page reader and keep PDF page progress synced.",
        path: `/pdf/${encodeURIComponent(activeSource.itemId)}`,
        icon: FileText,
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
