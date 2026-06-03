import type { ComponentType } from "react";

export type DashboardView = "home" | "collection" | "source";
export type CollectionId = "reading" | "podcast" | "audiobook" | "visual-reading";
export type SourceType = "epub" | "podcast" | "audiobook" | "comic";

export type SubscriptionSourceType =
  | "reading"
  | "podcast"
  | "audiobook"
  | "visual-reading";

export interface SubscriptionItem {
  subscription_id: number;
  source_id: string;
  source_type: SubscriptionSourceType;
  title: string;
  cover_url?: string | null;
  summary?: string | null;
}

export interface ShelfItem {
  item_db_id: number;
  item_id: string;
  title: string;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  summary?: string | null;
  mode_capabilities?: Record<string, string>;
}

export interface DownloadItem {
  item_db_id: number;
  status: string;
}

export interface EpubCatalogItem {
  id?: string;
  filename?: string;
  thumbnail_url?: string | null;
  index_status?: string | null;
  source_format?: string | null;
}

export interface EpubCatalogMeta {
  coverImage?: string;
  indexStatus?: string | null;
  sourceFormat?: string | null;
}

export interface ComicCatalogItem {
  id?: string;
  filename?: string;
  title?: string;
  format?: string;
  page_count?: number;
  thumbnail_url?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface UnitItem {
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
}

export interface PodcastFeedItem {
  id: number;
  title?: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  description?: string | null;
  episode_count?: number;
}

export interface PodcastTrendingRaw {
  itunes_id: number;
  title?: string;
  author?: string;
  genre?: string;
  episode_count: number;
  rss_url?: string;
  artwork_url?: string;
  is_subscribed?: boolean;
}

export interface SourceSummaryPreviewItem {
  id: string;
  source_type: SourceType;
  item_id: string;
  title: string;
  subtitle?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  summary?: string | null;
  stat?: string | null;
  is_problem?: boolean | null;
  problem_label?: string | null;
  problem_detail?: string | null;
}

export interface SourceSummaryCollection {
  count: number;
  previews: SourceSummaryPreviewItem[];
}

export interface SourceSummaryResponse {
  schema_version?: string;
  collections: Record<CollectionId, SourceSummaryCollection>;
}

export interface ContinueApiItem {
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
}

export interface SourceCard {
  id: string;
  sourceType: SourceType;
  itemId: string;
  collectionId: CollectionId;
  title: string;
  subtitle: string;
  summary: string;
  stat: string;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
  isProblem?: boolean;
  problemLabel?: string;
  problemDetail?: string;
}

export interface ContinueItem {
  id: string;
  title: string;
  type: string;
  subtitle: string;
  modeBadge?: string;
  chapterBadge?: string;
  progress?: number;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
  actionText: string;
  path: string;
  icon: ComponentType<{ className?: string }>;
  sourceCollectionId?: CollectionId;
  sourceId?: string;
}

export interface LearningMode {
  id: string;
  title: string;
  description: string;
  path: string;
  icon: ComponentType<{ className?: string }>;
}

export interface EpubDetail {
  loading: boolean;
  resumeSourceId: string | null;
  resumeStudySourceId: string | null;
  hasSentenceStudyUnits: boolean;
  chapterCount: number;
  studiedCount: number;
  error?: string | null;
}
