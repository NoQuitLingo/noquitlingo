export type UnifiedSourceType = "podcast" | "audiobook";

export type SegmentItem = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  segmentIndex: number;
};

export type LookupItem = {
  key: string;
  kind: "word" | "phrase";
  text: string;
  sentence: string;
  sentenceIndex: number;
  sourceId: string;
  count: number;
};

export type UnclearMark = {
  id: string;
  text: string;
  markTime: number;
  sentenceIndex?: number;
  sourceId?: string;
  startTime?: number;
  endTime?: number;
  markCount?: number;
  jumpCount?: number;
  lastMarkedAt?: string;
  autoReplayCountUsed?: number;
};

export type PodcastReviewUnclearMark = {
  sentence: string;
  sentence_index: number;
  source_id: string;
  marked_at_time: number;
  start_time: number;
  end_time: number;
  mark_count: number;
  jump_count: number;
  last_marked_at: string;
  auto_replay_count_used: number;
};

export type StudyBasketItem = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  segmentIndex: number;
};

export type BookmarkedSentence = {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  segmentIndex: number;
};
