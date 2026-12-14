import type { ComponentType } from "react";
import type {
  EpubContinueStackTransition,
  EpubNextChapterHandoff,
} from "@lumoralingo/shared";

export type CollectionId =
  "reading" | "podcast" | "audiobook" | "visual-reading";
export type SourceType = "epub" | "podcast" | "audiobook" | "comic" | "pdf";

export type ContinueApiItem = {
  id: string;
  source_type: SourceType;
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline"
    | "visual_reading";
  title: string;
  subtitle?: string;
  chapter_title?: string | null;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  native_progress_label?: string | null;
  updated_at?: string | null;
  path: string;
  source_collection_id?: CollectionId;
  source_card_id?: string;
  playback_mode?: "single" | "playlist" | "channel" | null;
  playback_source_type?: "single" | "playlist" | "channel" | null;
  playback_source_id?: string | null;
  playback_source_name?: string | null;
  order_mode?: "ordered" | "shuffle" | null;
  playlist_id?: string | null;
  playlist_name?: string | null;
  next_episode_id?: number | null;
  next_episode_title?: string | null;
  next_chapter_handoff?: EpubNextChapterHandoff | null;
};

export type SourceCard = {
  id: string;
  sourceType: SourceType;
  itemId: string;
  collectionId: CollectionId;
  title: string;
  subtitle: string;
  summary: string;
  stat: string;
  coverGlyph: string;
  coverImage?: string;
  toneIndex: number;
  isProblem?: boolean;
  problemText?: string;
  problemTitle?: string;
};

export type ContinueItem = {
  id: string;
  sourceType?: SourceType;
  title: string;
  type: string;
  subtitle: string;
  modeBadge?: string;
  chapterBadge?: string;
  progress?: number;
  coverGlyph: string;
  coverImage?: string;
  path: string;
  icon: ComponentType<{ size?: number; color?: string }>;
  sourceCollectionId?: CollectionId;
  sourceId?: string;
  stackedItems?: ContinueItem[];
  stackCount?: number;
  stackTransition?: EpubContinueStackTransition;
};
