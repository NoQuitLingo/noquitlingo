export type ReviewModeId = "sentence" | "reading" | "podcast";
export type ContentReviewEntityId = number | string;

export interface SentencePreviewItem {
  id: number;
  sentence_text?: string;
  source_id?: string;
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
}

export interface SentenceQueueData {
  dueCount: number;
  items: SentencePreviewItem[];
}

interface ReviewWorkspaceMediaItem {
  id: ContentReviewEntityId;
  title: string;
  subtitle?: string | null;
  metadata?: Record<string, unknown>;
  metadata_json?: Record<string, unknown>;
}

export interface ReadingReviewWorkspaceItem extends ReviewWorkspaceMediaItem {
  unit_source_id: string;
  due_at?: string;
}

export interface ContentReviewWorkspaceItem extends ReviewWorkspaceMediaItem {
  content_scope_id?: string;
  current_stage?: number;
  next_due_at?: string;
  episode_id?: number;
  asset_url?: string | null;
}

export interface ContentQueueData<TItem extends ReviewWorkspaceMediaItem> {
  dueCount: number;
  totalCount: number;
  items: TItem[];
}

export interface PodcastReviewQueueData extends ContentQueueData<ContentReviewWorkspaceItem> {
  newCount: number;
  pendingSyncCount: number;
  uploadFailedCount: number;
}

export interface ReviewWorkspaceData {
  sentence: SentenceQueueData;
  reading: ContentQueueData<ReadingReviewWorkspaceItem>;
  podcast: PodcastReviewQueueData;
}

export interface ReviewWorkspaceInputData {
  sentence?: Partial<SentenceQueueData>;
  reading?: Partial<ContentQueueData<ReadingReviewWorkspaceItem>>;
  podcast?: Partial<PodcastReviewQueueData>;
}

export const REVIEW_MODE_ORDER: ReviewModeId[] = [
  "sentence",
  "reading",
  "podcast",
];

export const EMPTY_REVIEW_WORKSPACE_DATA: ReviewWorkspaceData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: {
    dueCount: 0,
    newCount: 0,
    pendingSyncCount: 0,
    uploadFailedCount: 0,
    totalCount: 0,
    items: [],
  },
};

export const mergeReviewWorkspaceData = (
  data?: ReviewWorkspaceInputData,
): ReviewWorkspaceData => ({
  sentence: {
    ...EMPTY_REVIEW_WORKSPACE_DATA.sentence,
    ...(data?.sentence || {}),
  },
  reading: {
    ...EMPTY_REVIEW_WORKSPACE_DATA.reading,
    ...(data?.reading || {}),
  },
  podcast: {
    ...EMPTY_REVIEW_WORKSPACE_DATA.podcast,
    ...(data?.podcast || {}),
  },
});

export const normalizeReviewTab = (
  tab: string | null | undefined,
): ReviewModeId | null => {
  if (tab === "sentence") return "sentence";
  if (tab === "reading" || tab === "article") return "reading";
  if (tab === "podcast") return "podcast";
  return null;
};

export const hasDueReviewMode = (
  data: ReviewWorkspaceData,
  mode: ReviewModeId,
) =>
  data[mode].dueCount > 0 ||
  (mode === "podcast" &&
    (data.podcast.newCount > 0 ||
      data.podcast.pendingSyncCount > 0 ||
      data.podcast.uploadFailedCount > 0));

export const getFirstDueMode = (
  data: ReviewWorkspaceData,
): ReviewModeId | null =>
  REVIEW_MODE_ORDER.find((mode) => hasDueReviewMode(data, mode)) || null;

export const isReviewWorkspaceEmpty = (data: ReviewWorkspaceData) =>
  REVIEW_MODE_ORDER.every((mode) => !hasDueReviewMode(data, mode));

export const selectReviewWorkspaceMode = (
  data: ReviewWorkspaceData,
  urlMode: ReviewModeId | null,
  recentMode: ReviewModeId | null,
): ReviewModeId | null => {
  if (isReviewWorkspaceEmpty(data)) return null;
  if (urlMode) return urlMode;
  if (recentMode) return recentMode;
  return getFirstDueMode(data);
};

export const buildReadingReviewHref = (item: ReadingReviewWorkspaceItem) =>
  `/reading?source_id=${encodeURIComponent(item.unit_source_id)}&review_item_id=${encodeURIComponent(String(item.id))}&review_mode=content_review`;

export const buildReviewWorkspaceTabHref = (mode: ReviewModeId) =>
  `/review?tab=${mode}`;

export const buildReviewLaunchHref = (
  mode: ReviewModeId,
  data: ReviewWorkspaceData,
) => {
  if (mode === "sentence") return "/review/sentences";
  if (mode === "reading") {
    const item = data.reading.items[0];
    return data.reading.dueCount > 0 && item
      ? buildReadingReviewHref(item)
      : buildReviewWorkspaceTabHref("reading");
  }
  if (data.podcast.dueCount > 0) return "/review/podcast-clips?queue=due";
  if (data.podcast.newCount > 0) return "/review/podcast-clips?queue=new";
  return buildReviewWorkspaceTabHref("podcast");
};
