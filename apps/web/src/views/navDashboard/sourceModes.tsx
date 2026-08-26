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
}: {
  activeSource: SourceCard | null;
  epubDetails: Record<string, EpubDetail>;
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
        title: "Immersive Reading",
        description: "先进入该书文章列表，再选择具体章节开始阅读。",
        path: `/reading?book_id=${encodeURIComponent(activeSource.itemId)}`,
        icon: TextSelect,
      },
      ...(canOpenSentenceStudy
        ? [
            {
              id: "sentence-study",
              title: "Sentence Mastery",
              description: "先进入章节列表，逐句拆解学习。",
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
              description: "直接回到最近未完成的学习章节。",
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
            title: "PDF Reading",
            description:
              "Open the fixed-layout PDF reader with saved page progress.",
            path: `/pdf/${encodeURIComponent(activeSource.itemId)}`,
            icon: TextSelect,
          },
        ];
  }

  if (activeSource.sourceType === "podcast") {
    return [
      {
        id: "channel-feed",
        title: "Channel Feed",
        description: "进入来源频道，选择剧集播放。",
        path: `/podcast/feed/${activeSource.itemId}`,
        icon: Radio,
      },
      {
        id: "intensive-listening",
        title: "Interactive Transcript",
        description: "精听模式；缺字幕可在剧集详情转录。",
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
            title: "Visual Reader",
            description: "Open the comic reader with saved page progress.",
            path: `/comic/${encodeURIComponent(activeSource.itemId)}`,
            icon: Images,
          },
        ];
  }

  const audiobookOrigin = activeSource.audiobookOrigin ?? "remote";
  return [
    {
      id: "audiobook-player",
      title: "Casual Listening",
      description: "进入有声书播放页，按章节听读。",
      path: buildAudiobookPlaybackPath(
        activeSource.itemId,
        audiobookOrigin,
        "casual",
      ),
      icon: Headphones,
    },
    {
      id: "timeline-study",
      title: "Timeline Subtitle Study",
      description: "时间轴字幕精听；缺字幕可生成转录。",
      path: buildAudiobookPlaybackPath(
        activeSource.itemId,
        audiobookOrigin,
        "timeline",
      ),
      icon: Subtitles,
    },
  ];
};
