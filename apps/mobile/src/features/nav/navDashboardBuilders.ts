import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";
import {
  applyEpubNextChapterHandoff,
  canOpenSentenceStudySourceMode,
  getContinueDisplayText,
  groupEpubContinueItems,
} from "@lumoralingo/shared";
import {
  type PodcastFeed,
  type SourceShelfItem,
  type SourceSummaryPreviewItem,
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

export type NavDashboardLocalization = {
  t: I18nRuntime["t"];
  formatNumber: LocaleFormatter["formatNumber"];
};

export type BuildCollectionSourcesInput = NavDashboardLocalization & {
  podcastFeeds: PodcastFeed[];
  assetUrlResolver: AssetUrlResolver;
};

const getCollectionLabels = (
  t: I18nRuntime["t"],
): Record<CollectionId, string> => ({
  reading: t("navigation:dashboard.source.readingSource"),
  podcast: t("navigation:dashboard.source.podcastChannel"),
  audiobook: t("navigation:dashboard.source.audiobookSource"),
  "visual-reading": t("navigation:dashboard.source.visualReading"),
});

const localizeKnownStat = (
  value: string | null | undefined,
  { formatNumber, t }: NavDashboardLocalization,
): string | null => {
  const stat = value?.trim();
  if (!stat) return null;

  const normalized = stat.toLowerCase();
  if (normalized === "ready") {
    return t("navigation:dashboard.source.ready");
  }
  if (normalized === "subscribed") {
    return t("navigation:dashboard.source.subscribed");
  }

  const countMatch = /^(\d+)\s+(episodes?|pages?|tracks?)$/i.exec(stat);
  if (!countMatch) return stat;

  const count = Number(countMatch[1]);
  const values = { count, formattedCount: formatNumber(count) };
  const unit = countMatch[2].toLowerCase();
  if (unit.startsWith("episode")) {
    return t("navigation:dashboard.episodeCount", values);
  }
  if (unit.startsWith("page")) {
    return t("navigation:dashboard.source.pageCount", values);
  }
  return t("navigation:dashboard.source.trackCount", values);
};

const getPreviewProblemCopy = (
  item: SourceSummaryPreviewItem,
  t: I18nRuntime["t"],
) => {
  const diagnosticText = [
    item.problem_label,
    item.problem_detail,
    item.stat,
    item.summary,
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();

  if (diagnosticText.includes("migration")) {
    return {
      title: t("navigation:dashboard.source.learningMigration"),
      message: t("navigation:dashboard.source.migrationMessage"),
    };
  }
  if (diagnosticText.includes("drm")) {
    return {
      title: t("navigation:dashboard.source.drmBlocked"),
      message: t("navigation:dashboard.source.drmMessage"),
    };
  }
  if (item.source_type === "comic") {
    return {
      title: t("navigation:dashboard.errors.unreadableArchive"),
      message: t("navigation:dashboard.errors.unreadableArchiveMessage"),
    };
  }
  return {
    title: t("navigation:dashboard.source.conversionFailed"),
    message: t("navigation:dashboard.errors.sourceUnavailableMessage"),
  };
};

export function buildCollectionSources({
  assetUrlResolver,
  formatNumber,
  podcastFeeds,
  t,
}: BuildCollectionSourcesInput): Record<CollectionId, SourceCard[]> {
  const podcastSources = podcastFeeds.map((feed, index) => ({
    id: `podcast:feed:${feed.id}`,
    sourceType: "podcast" as const,
    itemId: String(feed.id),
    collectionId: "podcast" as const,
    title: safeTitle(
      feed.title,
      t("navigation:dashboard.continue.types.podcast"),
    ),
    subtitle: t("navigation:dashboard.source.podcastChannel"),
    summary:
      feed.description ||
      t("navigation:dashboard.modes.channelFeed.description"),
    stat:
      typeof feed.episode_count === "number"
        ? t("navigation:dashboard.episodeCount", {
            count: feed.episode_count,
            formattedCount: formatNumber(feed.episode_count),
          })
        : t("navigation:dashboard.source.subscribed"),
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
  formatNumber,
  summary,
  t,
}: NavDashboardLocalization & {
  assetUrlResolver: AssetUrlResolver;
  epubDetails?: Record<string, EpubDetail>;
  summary: SourceSummaryResponse | null | undefined;
}): Record<CollectionId, SourceCard[]> {
  const collectionLabels = getCollectionLabels(t);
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
      const problemCopy = isProblem ? getPreviewProblemCopy(item, t) : null;
      const epubDetail =
        item.source_type === "epub" ? epubDetails[item.item_id] : undefined;
      const activityStat =
        epubDetail && !epubDetail.loading && epubDetail.chapterCount > 0
          ? t("navigation:dashboard.activityProgress", {
              studied: formatNumber(epubDetail.studiedCount),
              total: formatNumber(epubDetail.chapterCount),
            })
          : null;
      result[targetCollectionId].push({
        id: item.id,
        sourceType: item.source_type,
        itemId: item.item_id,
        collectionId: targetCollectionId,
        title: safeTitle(item.title, t("navigation:dashboard.source.untitled")),
        subtitle: safeTitle(
          item.subtitle || undefined,
          collectionLabels[targetCollectionId],
        ),
        summary:
          problemCopy?.message ||
          item.summary ||
          collectionLabels[targetCollectionId],
        stat:
          problemCopy?.title ||
          (!isProblem && activityStat
            ? activityStat
            : localizeKnownStat(item.stat, { formatNumber, t }) ||
              t("navigation:dashboard.source.ready")),
        coverGlyph: titleGlyph(item.title),
        coverImage:
          resolveSourceListCoverUrl(item, assetUrlResolver) || undefined,
        toneIndex: index,
        ...(isProblem
          ? {
              isProblem: true,
              problemTitle: problemCopy?.title,
              problemText: problemCopy?.message,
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
  formatNumber,
  items,
  t,
}: NavDashboardLocalization & {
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
    const isDrmBlocked = item.index_error?.toLowerCase().includes("drm");
    const problemTitle =
      indexStatus === "migration_blocked"
        ? t("navigation:dashboard.source.learningMigration")
        : indexStatus === "pending_materialization"
          ? t("navigation:dashboard.source.unsupported")
          : isDrmBlocked
            ? t("navigation:dashboard.source.drmBlocked")
            : t("navigation:dashboard.source.conversionFailed");
    const problemText =
      indexStatus === "migration_blocked"
        ? t("navigation:dashboard.source.migrationMessage")
        : indexStatus === "pending_materialization"
          ? t("navigation:dashboard.source.formatNotReady", {
              format: sourceFormatLabel,
            })
          : isDrmBlocked
            ? t("navigation:dashboard.source.drmMessage")
            : t("navigation:dashboard.source.formatIndexFailed", {
                format: sourceFormatLabel,
              });
    const epubDetail = sourceType === "epub" ? epubDetails[item.item_id] : null;
    const activityStat =
      epubDetail && !epubDetail.loading && epubDetail.chapterCount > 0
        ? t("navigation:dashboard.activityProgress", {
            studied: formatNumber(epubDetail.studiedCount),
            total: formatNumber(epubDetail.chapterCount),
          })
        : null;
    const indexStat =
      indexStatus === "indexing"
        ? t("navigation:dashboard.source.indexing")
        : indexStatus === "discovered" ||
            indexStatus === "queued" ||
            indexStatus === "pending"
          ? t("navigation:dashboard.source.queued")
          : indexStatus === "too_many_units"
            ? t("navigation:dashboard.source.tooLarge")
            : indexStatus && indexStatus !== "indexed"
              ? t("navigation:dashboard.source.notReady")
              : null;

    return {
      id:
        sourceType === "pdf" ? `pdf:${item.item_id}:0` : `epub:${item.item_id}`,
      sourceType,
      itemId: item.item_id,
      collectionId: "reading",
      title: safeTitle(item.title, t("navigation:dashboard.source.untitled")),
      subtitle:
        sourceType === "pdf"
          ? t("navigation:dashboard.source.pdfDocument")
          : t("navigation:dashboard.source.epubSource"),
      summary:
        item.summary ||
        (sourceType === "pdf"
          ? t("navigation:dashboard.source.pdfDocument")
          : t("navigation:dashboard.source.readingSource")),
      stat: isProblem
        ? problemTitle
        : indexStat || activityStat || t("navigation:dashboard.source.ready"),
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
  formatNumber,
  t,
}: NavDashboardLocalization & {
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
        ? t("navigation:dashboard.continue.types.reading")
        : record.source_type === "podcast"
          ? t("navigation:dashboard.continue.types.podcast")
          : record.source_type === "comic"
            ? t("navigation:dashboard.continue.types.visualReading")
            : record.source_type === "pdf"
              ? t("navigation:dashboard.continue.types.pdf")
              : t("navigation:dashboard.continue.types.audiobook");

    const defaultModeBadge =
      record.mode === "sentence_study"
        ? t("navigation:dashboard.continue.badges.sentence")
        : record.mode === "podcast_intensive"
          ? t("navigation:dashboard.continue.badges.intensive")
          : record.mode === "audiobook_timeline"
            ? t("navigation:dashboard.continue.badges.timeline")
            : record.mode === "audiobook_casual"
              ? t("navigation:dashboard.continue.badges.casual")
              : record.source_type === "comic" &&
                  record.mode === "visual_reading"
                ? t("navigation:dashboard.continue.badges.comic")
                : undefined;

    const isNormalPodcast =
      record.source_type === "podcast" && record.mode === "podcast_normal";
    const modeBadge = isNormalPodcast
      ? record.playback_mode === "playlist"
        ? t("navigation:dashboard.continue.badges.playlist")
        : record.playback_mode === "channel"
          ? t("navigation:dashboard.continue.badges.channel")
          : record.playback_mode === "single"
            ? t("navigation:dashboard.continue.badges.single")
            : defaultModeBadge
      : defaultModeBadge;

    let chapterBadge: string | undefined;
    if (record.source_type === "epub" && typeof record.source_id === "string") {
      const parts = record.source_id.split(":");
      if (parts.length >= 3) {
        const rawIndex = Number(parts[2]);
        if (Number.isFinite(rawIndex) && rawIndex >= 0) {
          chapterBadge = t("navigation:dashboard.continue.chapter", {
            number: formatNumber(Math.floor(rawIndex) + 1),
          });
        }
      }
    }

    const displayText = getContinueDisplayText(record, {
      continueLearning: t("navigation:dashboard.source.continueLearning"),
      untitled: t("navigation:dashboard.source.untitled"),
    });
    const subtitle =
      isNormalPodcast &&
      (record.playback_mode === "playlist" ||
        record.playback_mode === "channel") &&
      record.next_episode_title
        ? t("navigation:dashboard.continue.next", {
            title: record.next_episode_title,
          })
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

    return applyEpubNextChapterHandoff(record, nextItem, (chapterNumber) =>
      t("navigation:dashboard.continue.chapter", {
        number: formatNumber(chapterNumber),
      }),
    );
  });

  return groupEpubContinueItems(continueRecords, items);
}

export type BuildSourceModesInput = Pick<NavDashboardLocalization, "t"> & {
  activeSource: SourceCard | null;
  epubDetails: Record<string, EpubDetail>;
};

export function buildSourceModes({
  activeSource,
  epubDetails,
  t,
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
        title: t("navigation:dashboard.modes.immersiveReading.title"),
        description: t(
          "navigation:dashboard.modes.immersiveReading.description",
        ),
        path: `/reading?book_id=${encodeURIComponent(activeSource.itemId)}`,
        icon: BookOpen,
      },
      ...(canOpenSentenceStudy
        ? [
            {
              id: "sentence-study",
              title: t("navigation:dashboard.modes.sentenceMastery.title"),
              description: t(
                "navigation:dashboard.modes.sentenceMastery.description",
              ),
              path: `/sentence-study?book_id=${encodeURIComponent(activeSource.itemId)}`,
              icon: Target,
            },
          ]
        : []),
      ...(resumePath
        ? [
            {
              id: "resume-last",
              title: t("navigation:dashboard.modes.resumeChapter.title"),
              description: t(
                "navigation:dashboard.modes.resumeChapter.description",
              ),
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
        title: t("navigation:dashboard.modes.channelFeed.title"),
        description: t("navigation:dashboard.modes.channelFeed.description"),
        path: `/podcast/feed/${activeSource.itemId}`,
        icon: Radio,
      },
      {
        id: "intensive-listening",
        title: t("navigation:dashboard.modes.interactiveTranscript.title"),
        description: t(
          "navigation:dashboard.modes.interactiveTranscript.description",
        ),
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
        title: t("navigation:dashboard.modes.visualReader.title"),
        description: t("navigation:dashboard.modes.visualReader.description"),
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
        title: t("navigation:dashboard.modes.pdfReader.title"),
        description: t("navigation:dashboard.modes.pdfReader.description"),
        path: `/pdf/${encodeURIComponent(activeSource.itemId)}`,
        icon: FileText,
      },
    ];
  }

  return [
    {
      id: "audiobook-player",
      title: t("navigation:dashboard.modes.casualListening.title"),
      description: t("navigation:dashboard.modes.casualListening.description"),
      path: `/audiobook/${encodeURIComponent(activeSource.itemId)}`,
      icon: Headphones,
    },
    {
      id: "timeline-study",
      title: t("navigation:dashboard.modes.timelineStudy.title"),
      description: t("navigation:dashboard.modes.timelineStudy.description"),
      path: `/player/audiobook/${encodeURIComponent(activeSource.itemId)}`,
      icon: Subtitles,
    },
  ];
}
