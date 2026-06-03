import { type ComponentType } from "react";
import {
  BookOpen,
  Headphones,
  Radio,
  Subtitles,
  Target,
} from "lucide-react-native";
import {
  type ItunesSearchResult,
  type SourceDiscoverItem,
} from "@lumoralingo/api";

export type DashboardView = "home" | "collection" | "source";
export type CollectionId = "reading" | "podcast" | "audiobook" | "visual-reading";
export type SourceType = "epub" | "podcast" | "audiobook" | "comic";

export type ContinueApiItem = {
  id: string;
  source_type: "epub" | "podcast" | "audiobook" | "comic";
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
};

export type ContinueResponse = {
  items?: ContinueApiItem[];
};

export type EpubCatalogItem = {
  id?: string;
  filename?: string;
  thumbnail_url?: string | null;
};

export type EpubCatalogResponse = {
  items?: EpubCatalogItem[];
};

export type ComicCatalogItem = {
  id?: string;
  filename?: string;
  title?: string;
  format?: string;
  page_count?: number;
  thumbnail_url?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type ComicCatalogResponse = {
  source_type?: "comic";
  items?: ComicCatalogItem[];
};

export type UnitItem = {
  source_id: string;
  sentence_count?: number;
  capabilities?: { supports_sentence_study?: boolean };
  status?: "not_started" | "in_progress" | "completed";
  content_progress?: {
    anchor?: { kind: "sentence" | "page"; index: number } | null;
    current_index?: number | null;
    total?: number | null;
    updated_at?: string | null;
  };
};

export type EpubUnitsWithStatusResponse = {
  units?: UnitItem[];
};

export type EpubDetail = {
  loading: boolean;
  resumeSourceId: string | null;
  resumeStudySourceId: string | null;
  hasSentenceStudyUnits: boolean;
  chapterCount: number;
  studiedCount: number;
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
};

export type LearningMode = {
  id: string;
  title: string;
  description: string;
  path: string;
  icon: ComponentType<{ size?: number; color?: string }>;
};

export type DiscoverRailData = {
  readingSources: SourceDiscoverItem[];
  audiobookSources: SourceDiscoverItem[];
  podcastSources: ItunesSearchResult[];
  errorMessage: string | null;
};

export type DiscoverMarqueeItem = {
  key: string;
  sourceType: "reading" | "audiobook" | "podcast";
  title: string;
  subtitle: string;
  summary: string;
  coverImage?: string;
  meta: string;
  supports?: string[];
  isSubscribed: boolean;
  payload:
    | {
        kind: "discover";
        item: SourceDiscoverItem;
      }
    | {
        kind: "podcast";
        item: ItunesSearchResult;
      };
};

export const COLLECTION_META: Record<
  CollectionId,
  {
    title: string;
    subtitle: string;
    description: string;
    icon: ComponentType<{ size?: number; color?: string }>;
  }
> = {
  reading: {
    title: "Reading Sources",
    subtitle: "EPUB books and articles",
    description: "Choose a source, then open reading or sentence workflows.",
    icon: BookOpen,
  },
  podcast: {
    title: "Podcast Sources",
    subtitle: "Subscribed channels",
    description: "Open channel feeds and enter intensive transcript sessions.",
    icon: Radio,
  },
  audiobook: {
    title: "Audiobook Sources",
    subtitle: "Narrated books",
    description: "Use one source for casual listening and timeline study.",
    icon: Headphones,
  },
  "visual-reading": {
    title: "Visual Reading",
    subtitle: "Comics and image stories",
    description: "Image-based stories and comics with saved page progress.",
    icon: BookOpen,
  },
};

export const MODE_ICONS = {
  BookOpen,
  Headphones,
  Radio,
  Subtitles,
  Target,
};
