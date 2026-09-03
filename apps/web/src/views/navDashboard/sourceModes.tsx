import type { I18nRuntime } from "@lumoralingo/i18n";
import { canOpenSentenceStudySourceMode } from "@lumoralingo/shared";
import {
  Headphones,
  Images,
  Play,
  Radio,
  Subtitles,
  Target,
  TextSelect,
} from "lucide-react";

import { buildAudiobookPlaybackPath } from "../../api/audiobook";
import type { EpubDetail, LearningMode, SourceCard } from "./types";

export const buildSourceModes = ({
  activeSource,
  epubDetails,
  t,
}: {
  activeSource: SourceCard | null;
  epubDetails: Record<string, EpubDetail>;
  t: I18nRuntime["t"];
}): LearningMode[] => {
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
        icon: TextSelect,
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

  if (activeSource.sourceType === "pdf") {
    return activeSource.isProblem
      ? []
      : [
          {
            id: "pdf-reading",
            title: t("navigation:dashboard.modes.pdfReading.title"),
            description: t("navigation:dashboard.modes.pdfReading.description"),
            path: `/pdf/${encodeURIComponent(activeSource.itemId)}`,
            icon: TextSelect,
          },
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
    return activeSource.isProblem
      ? []
      : [
          {
            id: "comic-reader",
            title: t("navigation:dashboard.modes.visualReader.title"),
            description: t(
              "navigation:dashboard.modes.visualReader.description",
            ),
            path: `/comic/${encodeURIComponent(activeSource.itemId)}`,
            icon: Images,
          },
        ];
  }

  const audiobookOrigin = activeSource.audiobookOrigin ?? "remote";
  return [
    {
      id: "audiobook-player",
      title: t("navigation:dashboard.modes.casualListening.title"),
      description: t("navigation:dashboard.modes.casualListening.description"),
      path: buildAudiobookPlaybackPath(
        activeSource.itemId,
        audiobookOrigin,
        "casual",
      ),
      icon: Headphones,
    },
    {
      id: "timeline-study",
      title: t("navigation:dashboard.modes.timelineStudy.title"),
      description: t("navigation:dashboard.modes.timelineStudy.description"),
      path: buildAudiobookPlaybackPath(
        activeSource.itemId,
        audiobookOrigin,
        "timeline",
      ),
      icon: Subtitles,
    },
  ];
};
