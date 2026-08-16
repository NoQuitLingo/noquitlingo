import {
  applyEpubNextChapterHandoff,
  getContinueDisplayText,
  groupEpubContinueItems,
} from "@lumoralingo/shared";
import {
  BookOpen,
  FileText,
  Headphones,
  Images,
  Radio,
  Subtitles,
  Target,
} from "lucide-react";
import type { ComponentType } from "react";

import { resolveCoverImageUrl } from "../../utils/mediaUrl";
import { titleGlyph, withTone } from "./coverCard";
import type { ContinueApiItem, ContinueItem } from "./types";

export const groupContinueItems = (
  continueRecords: ContinueApiItem[],
): ContinueItem[] =>
  groupEpubContinueItems(continueRecords, buildContinueItems(continueRecords));

export const buildContinueItems = (
  continueRecords: ContinueApiItem[],
): ContinueItem[] => {
  return continueRecords.map((record, index) => {
    let icon: ComponentType<{ className?: string }> = Target;
    if (record.mode === "podcast_normal") icon = Radio;
    else if (record.mode === "podcast_intensive") icon = Subtitles;
    else if (record.mode === "audiobook_timeline") icon = Subtitles;
    else if (record.mode === "audiobook_casual") icon = Headphones;
    else if (record.source_type === "pdf") icon = FileText;
    else if (record.mode === "reading") icon = BookOpen;
    else if (record.mode === "visual_reading") icon = Images;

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
    const actionText = isNormalPodcast
      ? record.playback_mode === "playlist"
        ? "Continue playlist"
        : record.playback_mode === "channel"
          ? "Continue channel"
          : record.playback_mode === "single"
            ? "Continue podcast"
            : "Continue"
      : "Continue";

    const nextItem: ContinueItem = {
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
      coverTone: withTone(index + 1),
      coverImage: resolveCoverImageUrl(record.cover_image_url),
      actionText,
      path: record.path,
      icon,
      sourceCollectionId: record.source_collection_id,
      sourceId: record.source_card_id,
    };

    return applyEpubNextChapterHandoff(record, nextItem);
  });
};
