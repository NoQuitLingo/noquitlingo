import {
  applyEpubNextChapterHandoff,
  canOpenSentenceStudySourceMode,
  getContinueDisplayText,
  groupEpubContinueItems,
} from "@lumoralingo/shared";
import {
  type PodcastFeed,
  type SourceShelfItem,
  type SourceSummaryResponse,
} from "@lumoralingo/api";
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

  return {
    reading: [],
    podcast: podcastSources,
    audiobook: [],
    "visual-reading": [],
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
      const targetCollectionId = collectionId;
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

export function buildReadingSourceCards({
  assetUrlResolver,
  epubDetails = {},
  items,
}: {
  assetUrlResolver: AssetUrlResolver;
  epubDetails?: Record<string, EpubDetail>;
  items: SourceShelfItem[];
}): SourceCard[] {
  return items.map((item, index) => {
    const sourceFormat = item.source_format?.trim().toLowerCase();
    const sourceType = sourceFormat === "pdf" ? "pdf" : "epub";
    const indexStatus = item.index_status?.trim() || null;
    const sourceFormatLabel = sourceFormat?.toUpperCase() || "EPUB";
    const isProblem =
      indexStatus === "failed" ||
      indexStatus === "migration_blocked" ||
      indexStatus === "pending_materialization";
    const problemTitle =
      indexStatus === "migration_blocked"
        ? "Learning migration"
        : indexStatus === "pending_materialization"
          ? "Unsupported"
          : item.index_error?.toLowerCase().includes("drm")
            ? "DRM blocked"
            : "Conversion failed";
    const problemText =
      item.index_error?.trim() ||
      (indexStatus === "migration_blocked"
        ? "Saved reading and review positions are being migrated. Try again after indexing finishes."
        : indexStatus === "pending_materialization"
          ? `${sourceFormatLabel} reading is not ready yet.`
          : `${sourceFormatLabel} could not be indexed.`);
    const epubDetail = sourceType === "epub" ? epubDetails[item.item_id] : null;
    const activityStat =
      epubDetail && !epubDetail.loading && epubDetail.chapterCount > 0
        ? `${epubDetail.studiedCount}/${epubDetail.chapterCount} active`
        : null;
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
      id:
        sourceType === "pdf" ? `pdf:${item.item_id}:0` : `epub:${item.item_id}`,
      sourceType,
      itemId: item.item_id,
      collectionId: "reading",
      title: safeTitle(item.title),
      subtitle: sourceType === "pdf" ? "PDF document" : "EPUB source",
      summary:
        item.summary ||
        (sourceType === "pdf" ? "PDF document" : "Reading source"),
      stat: isProblem ? problemTitle : indexStat || activityStat || "Ready",
      coverGlyph: titleGlyph(item.title),
      coverImage:
        resolveSourceListCoverUrl(item, assetUrlResolver) || undefined,
      toneIndex: index,
      ...(isProblem
        ? {
            isProblem: true,
            problemTitle,
            problemText,
          }
        : {}),
    };
  });
}

export function buildMobileCollectionCounts(
  summary: SourceSummaryResponse | null | undefined,
): Record<CollectionId, number> {
  return {
    reading: summary?.collections?.reading?.count || 0,
    podcast: summary?.collections?.podcast?.count || 0,
    audiobook: summary?.collections?.audiobook?.count || 0,
    "visual-reading": summary?.collections?.["visual-reading"]?.count || 0,
  };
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
