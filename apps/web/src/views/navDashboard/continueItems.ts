import type { I18nRuntime, LocaleFormatter } from "@noquitlingo/i18n";
import {
  applyEpubNextChapterHandoff,
  getContinueDisplayText,
  groupEpubContinueItems,
} from "@noquitlingo/shared";
import {
  BookOpen,
  FileText,
  Headphones,
  Images,
  Radio,
  Subtitles,
} from "lucide-react";
import type { ComponentType } from "react";

import { SentenceStudyIcon } from "../../components/ui/SentenceStudyIcon";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import { titleGlyph, withTone } from "./coverCard";
import type { ContinueApiItem, ContinueItem } from "./types";

export type ContinueItemsLocalization = {
  t: I18nRuntime["t"];
  formatNumber: LocaleFormatter["formatNumber"];
};

export const groupContinueItems = (
  continueRecords: ContinueApiItem[],
  localization: ContinueItemsLocalization,
): ContinueItem[] =>
  groupEpubContinueItems(
    continueRecords,
    buildContinueItems(continueRecords, localization),
  );

export const buildContinueItems = (
  continueRecords: ContinueApiItem[],
  { formatNumber, t }: ContinueItemsLocalization,
): ContinueItem[] => {
  return continueRecords.map((record, index) => {
    let icon: ComponentType<{ className?: string }> = SentenceStudyIcon;
    if (record.mode === "podcast_normal") icon = Radio;
    else if (record.mode === "podcast_intensive") icon = Subtitles;
    else if (record.mode === "audiobook_timeline") icon = Subtitles;
    else if (record.mode === "audiobook_casual") icon = Headphones;
    else if (record.source_type === "pdf") icon = FileText;
    else if (record.mode === "reading") icon = BookOpen;
    else if (record.mode === "visual_reading") icon = Images;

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
    const actionText = isNormalPodcast
      ? record.playback_mode === "playlist"
        ? t("navigation:dashboard.continue.actions.playlist")
        : record.playback_mode === "channel"
          ? t("navigation:dashboard.continue.actions.channel")
          : record.playback_mode === "single"
            ? t("navigation:dashboard.continue.actions.podcast")
            : t("common:actions.continue")
      : t("common:actions.continue");

    const nextItem: ContinueItem = {
      id: record.id,
      title: displayText.title,
      type: typeLabel,
      showTypeLabel: record.source_type !== "comic",
      subtitle,
      modeBadge,
      chapterBadge,
      ...(typeof record.progress_percent === "number"
        ? { progress: Math.max(0, Math.min(100, record.progress_percent)) }
        : {}),
      coverGlyph: titleGlyph(record.title),
      coverTone: withTone(index + 1),
      coverImage: resolveCoverImageUrl(record.cover_image_url),
      actionText,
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
};
