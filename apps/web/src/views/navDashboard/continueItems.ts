import { getContinueDisplayText } from "@lumoralingo/shared";
import {
  BookOpen,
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

export const buildContinueItems = (
  continueRecords: ContinueApiItem[],
): ContinueItem[] => {
  return continueRecords.map((record, index) => {
    let icon: ComponentType<{ className?: string }> = Target;
    if (record.mode === "podcast_normal") icon = Radio;
    else if (record.mode === "podcast_intensive") icon = Subtitles;
    else if (record.mode === "audiobook_timeline") icon = Subtitles;
    else if (record.mode === "audiobook_casual") icon = Headphones;
    else if (record.mode === "reading") icon = BookOpen;
    else if (record.mode === "visual_reading") icon = Images;

    const typeLabel =
      record.source_type === "epub"
        ? "Reading"
        : record.source_type === "podcast"
          ? "Podcast"
          : record.source_type === "comic"
            ? "Visual Reading"
            : "Audiobook";

    const modeBadge =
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

    let chapterBadge: string | undefined;
    if (
      record.source_type === "epub" &&
      typeof record.source_id === "string"
    ) {
      const parts = record.source_id.split(":");
      if (parts.length >= 3) {
        const rawIndex = Number(parts[2]);
        if (Number.isFinite(rawIndex) && rawIndex >= 0) {
          chapterBadge = `Ch ${Math.floor(rawIndex) + 1}`;
        }
      }
    }

    const displayText = getContinueDisplayText(record);

    return {
      id: record.id,
      title: displayText.title,
      type: typeLabel,
      subtitle: displayText.subtitle,
      modeBadge,
      chapterBadge,
      ...(typeof record.progress_percent === "number"
        ? { progress: Math.max(0, Math.min(100, record.progress_percent)) }
        : {}),
      coverGlyph: titleGlyph(record.title),
      coverTone: withTone(index + 1),
      coverImage: resolveCoverImageUrl(record.cover_image_url),
      actionText: "Continue",
      path: record.path,
      icon,
      sourceCollectionId: record.source_collection_id,
      sourceId: record.source_card_id,
    };
  });
};
