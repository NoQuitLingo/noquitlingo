import type { I18nRuntime, LocaleFormatter } from "@lumoralingo/i18n";
import {
  applyEpubNextChapterHandoff,
  getContinueDisplayText,
  getContentDisplayTitle,
  getEpubContinueChapterDisplay,
  groupEpubContinueItems,
} from "@lumoralingo/shared";
import type {
  SourceSummaryPreviewItem,
  SourceSummaryResponse,
} from "@lumoralingo/api";
import {
  BookOpen,
  FileText,
  Headphones,
  Radio,
  Subtitles,
} from "lucide-react-native";

import { SentenceStudyIcon } from "../../components/ui/SentenceStudyIcon";
import { safeTitle, titleGlyph } from "../../utils/navHelpers";
import type {
  CollectionId,
  ContinueApiItem,
  ContinueItem,
  SourceCard,
} from "./navTypes";
import { resolveSourceListCoverUrl } from "../sources/sourceCoverUrl";

export type AssetUrlResolver = (value?: string | null) => string | undefined;

export type NavDashboardLocalization = {
  t: I18nRuntime["t"];
  formatNumber: LocaleFormatter["formatNumber"];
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

export function buildSourceSummaryPreviewSources({
  assetUrlResolver,
  formatNumber,
  summary,
  t,
}: NavDashboardLocalization & {
  assetUrlResolver: AssetUrlResolver;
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
      const isProblem = Boolean(item.is_problem);
      const problemCopy = isProblem ? getPreviewProblemCopy(item, t) : null;
      result[collectionId].push({
        id: item.id,
        sourceType: item.source_type,
        itemId: item.item_id,
        collectionId,
        title: getContentDisplayTitle(
          item,
          item.source_type === "pdf"
            ? t("content:pdf.title")
            : t("navigation:dashboard.source.untitled"),
        ),
        subtitle: safeTitle(
          item.subtitle || undefined,
          collectionId === "reading" || collectionId === "audiobook"
            ? ""
            : collectionLabels[collectionId],
        ),
        summary:
          problemCopy?.message ||
          item.summary ||
          collectionLabels[collectionId],
        stat:
          problemCopy?.title ||
          localizeKnownStat(item.stat, { formatNumber, t }) ||
          t("navigation:dashboard.source.ready"),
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
    let icon: ContinueItem["icon"] = SentenceStudyIcon;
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
    if (record.source_type === "epub") {
      // The spine index also counts front matter and image-only entries.
      chapterBadge =
        record.chapter_title?.trim() ||
        getEpubContinueChapterDisplay(record.subtitle) ||
        undefined;
      const rawIndex = Number(record.source_id?.split(":")[2]);
      if (!chapterBadge && Number.isFinite(rawIndex) && rawIndex >= 0) {
        chapterBadge = t("navigation:dashboard.continue.chapter", {
          number: formatNumber(Math.floor(rawIndex) + 1),
        });
      }
    }

    const displayText = getContinueDisplayText(record, {
      continueLearning: t("navigation:dashboard.source.continueLearning"),
      untitled: t("navigation:dashboard.source.untitled"),
      pdf: t("content:pdf.title"),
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
      sourceType: record.source_type,
      id: record.id,
      title: displayText.title,
      type: typeLabel,
      subtitle,
      modeBadge,
      chapterBadge,
      ...(typeof record.progress_percent === "number"
        ? { progress: Math.max(0, Math.min(100, record.progress_percent)) }
        : {}),
      coverGlyph: titleGlyph(record.title),
      coverImage: assetUrlResolver(record.cover_image_url) || undefined,
      path: record.path,
      icon,
      sourceCollectionId: record.source_collection_id,
      sourceId: record.source_card_id,
    };

    return applyEpubNextChapterHandoff(
      record,
      nextItem,
      (chapterNumber) =>
        record.next_chapter_handoff?.completed_chapter_title?.trim() ||
        t("navigation:dashboard.continue.chapter", {
          number: formatNumber(chapterNumber),
        }),
    );
  });

  return groupEpubContinueItems(continueRecords, items);
}
