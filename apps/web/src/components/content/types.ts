import type { ReactNode, RefObject } from "react";
import type { SourceTextLayout, ReadingTextLayout } from "@noquitlingo/shared";

// ============================================================
// Source & Block Types (Mirror backend enums)
// ============================================================

export const TEXT_SOURCE_TYPES = ["epub", "rss", "plain_text"] as const;

export type SourceType =
  | (typeof TEXT_SOURCE_TYPES)[number]
  | "podcast"
  | "audiobook" // Phase 2
  | "comic"; // Phase 3

export type BlockType =
  | "paragraph"
  | "image"
  | "heading"
  | "subtitle"
  | "horizontal_rule"
  | "audio_segment"; // Phase 2

export interface ContentCapabilities {
  has_catalog?: boolean;
  has_units?: boolean;
  has_text?: boolean;
  has_segments?: boolean;
  has_audio?: boolean;
  has_images?: boolean;
  has_timeline?: boolean;
  has_region_alignment?: boolean;
  supports_tts_fallback?: boolean;
  supports_highlight?: boolean;
  supports_sentence_study?: boolean;
}

// ============================================================
// Content Block
// ============================================================

export interface ContentInlineSpan {
  kind: string;
  start: number;
  end: number;
  attributes?: Record<string, string>;
}

export interface ContentSentenceSpan {
  start: number;
  end: number;
}

export interface ContentBlock extends SourceTextLayout {
  type: BlockType;

  // Stable reader anchors from backend (optional/additive)
  block_id?: string;
  anchor_id?: string;
  source_fragment?: string;
  page_index?: number;
  image_width?: number;
  image_height?: number;

  // For paragraph/heading/subtitle
  text?: string;
  sentences?: string[];
  sentence_spans?: ContentSentenceSpan[];
  inline_spans?: ContentInlineSpan[];
  semantic_role?: string;
  white_space?: "normal" | "pre";
  list_kind?: "unordered" | "ordered";
  list_level?: number;
  list_index?: number;

  // For image
  image_path?: string;
  alt?: string;
  caption?: string;

  // For heading
  level?: number;

  // For audio_segment (Phase 2)
  audio_url?: string;
  start_time?: number;
  end_time?: number;
  timed_spans?: import("@noquitlingo/shared").ClipTimedSpans;
}

// ============================================================
// Content Bundle (Main data structure)
// ============================================================

export interface ContentBundle {
  id: string;
  source_type: SourceType;
  title: string;

  // Primary content
  blocks: ContentBlock[];

  // Optional fields
  language?: string;
  audio_url?: string;
  thumbnail_url?: string;
  published_at?: string;
  full_text?: string;
  source_url?: string;
  metadata?: Record<string, unknown> & { capabilities?: ContentCapabilities };

  // Frontend-enriched fields (added by hooks)
  highlightSet?: Set<string>;
  studyWordSet?: Set<string>;
  studyPhraseSet?: Set<string>;

  /** Shared Wordbook phrases (same visual treatment as Wordbook words) */
  wordbookPhraseSet?: Set<string>;
  unclearSentenceMap?: Record<number, UnclearSentenceInfo>;
}

// ============================================================
// Unclear Sentence Info
// ============================================================

export interface UnclearSentenceInfo {
  sentence_index: number;
  unclear_choice: "vocabulary" | "grammar" | "both";
  max_simplify_stage?: number;
}

// ============================================================
// Reading Tracker Ref
// ============================================================

export interface ReadingTrackerRef {
  setContentSource?: (
    sourceId: string,
    sourceType?: string,
    title?: string,
  ) => void;
  setAnchor: (
    anchor: { kind: "sentence" | "page"; index: number },
    options?: { immediate?: boolean },
  ) => void;
  setProgressSuppressed: (suppressed: boolean) => void;
  flushProgress: () => Promise<void>;
  flushActivity: () => Promise<void>;
  onSentenceView: (index: number) => void;
  onPageView?: (index: number) => void;
  recordInteraction: () => void;
  onWordClick: () => void;
  onInteraction: () => void;
}

// ============================================================
// Renderer Props
// ============================================================

export interface ContentRendererProps {
  /** 内容数据 */
  bundle: ContentBundle;

  /** 词汇高亮集合 */
  highlightSet?: Set<string>;

  /** 学习单词集合 (looked up during study - amber underline) */
  studyWordSet?: Set<string>;

  /** 学习短语集合 (looked up during study - amber background) */
  studyPhraseSet?: Set<string>;

  /** Current review targets that should receive stronger word emphasis. */
  emphasizedStudyWordSet?: Set<string>;

  /** Current review targets that should receive stronger phrase emphasis. */
  emphasizedStudyPhraseSet?: Set<string>;

  /** Shared Wordbook phrases */
  wordbookPhraseSet?: Set<string>;

  /** 已知词汇集合 */
  knownWords?: Set<string>;

  /** 是否显示高亮 */
  showHighlights?: boolean;

  /** Limit lookup interaction to rendered highlights/collocations when requested. */
  interactiveLookupScope?: "all" | "highlighted";

  /** 获取句子的搭配词组回调 */
  getCollocations?: (sentence: string) => Collocation[];

  /** 不清楚句子映射 */
  unclearSentenceMap?: Record<number, UnclearSentenceInfo>;

  /** 词汇点击回调；音频渲染器会附带权威 segment index。 */
  onWordClick?: (
    word: string,
    sentence: string,
    keyWord?: string,
    segmentIndex?: number,
  ) => void;

  /** 句子点击回调 */
  onSentenceClick?: (sentence: string, meta?: Record<string, unknown>) => void;

  /** 图片点击回调 */
  onImageClick?: (src: string, alt?: string, caption?: string) => void;

  /** 自动转写回调 (Audiobook) */
  onTranscribe?: () => Promise<void>;

  /** 转写状态 (Audiobook) */
  isTranscribing?: boolean;

  /** 阅读追踪器 */
  tracker?: ReadingTrackerRef;

  /** 阅读追踪器 Ref（避免在父组件渲染阶段读取 ref.current） */
  trackerRef?: RefObject<ReadingTrackerRef | null>;

  /** 可见内容数量（渐进加载） */
  visibleCount?: number;

  /** 文章元数据（用于构建图片 URL 等） */
  metadata?: Record<string, unknown>;
}

// ============================================================
// Collocation
// ============================================================

export interface Collocation {
  reasoning?: string;
  text: string;
  key_word: string;
  start_word_idx: number;
  end_word_idx: number;
  difficulty?: 1 | 2 | 3;
  confidence?: number;
}

// ============================================================
// Content Renderer Interface
// ============================================================

export interface ContentRenderer {
  /**
   * 判断是否可以渲染该内容类型
   */
  canRender(bundle: ContentBundle): boolean;

  /**
   * 渲染内容
   */
  render(props: ContentRendererProps): ReactNode;

  /**
   * 可选：获取渲染器名称（用于调试）
   */
  readonly name?: string;
}

// ============================================================
// Audio Sync Types (Phase 2)
// ============================================================

export interface AudioSegment {
  index: number;
  text: string;
  sentences: string[];
  startTime: number;
  endTime: number;
}

export interface AudioSyncState {
  /** 当前播放时间 */
  currentTime: number;

  /** 是否正在播放 */
  isPlaying: boolean;

  /** 当前高亮的 segment index */
  activeSegmentIndex: number;

  /** 总时长 */
  duration: number;

  /** 播放速度 */
  playbackRate: number;
}

export interface AudioSyncActions {
  /** 播放/暂停 */
  togglePlay: () => void;

  /** 跳转到指定时间 */
  seekTo: (time: number) => void;

  /** 跳转到指定 segment */
  seekToSegment: (index: number) => void;

  /** 设置播放速度 */
  setPlaybackRate: (rate: number) => void;
}

export interface UseAudioSyncReturn {
  state: AudioSyncState;
  actions: AudioSyncActions;
  audioRef: React.RefObject<HTMLAudioElement>;
}

// ============================================================
// Comic Types (Phase 3)
// ============================================================

export interface BoundingBox {
  x_percent: number;
  y_percent: number;
  width_percent: number;
  height_percent: number;
}

export interface TextRegion {
  id: string;
  text: string;
  bounds: BoundingBox;
  confidence: number;
  reading_order: number;
}

export interface ComicPage {
  page_index: number;
  image_url: string;
  text_regions: TextRegion[];
  full_text?: string;
}

// ============================================================
// Shared Block Component Props
// ============================================================

export interface SentenceBlockProps {
  sentenceIndex?: number;
  reviewSelectable?: boolean;
  reviewSelected?: boolean;
  /** 句子文本 */
  text: string;

  /** 词汇高亮集合 (COCA/CET vocabulary) */
  highlightSet?: Set<string>;

  /** 学习单词集合 (looked up during study - amber underline) */
  studyWordSet?: Set<string>;

  /** 学习短语集合 (looked up during study - amber background) */
  studyPhraseSet?: Set<string>;

  /** Current review targets that should receive stronger word emphasis. */
  emphasizedStudyWordSet?: Set<string>;

  /** Current review targets that should receive stronger phrase emphasis. */
  emphasizedStudyPhraseSet?: Set<string>;

  /** Shared Wordbook phrases */
  wordbookPhraseSet?: Set<string>;

  /** 已知词汇 */
  knownWords?: Set<string>;

  /** 是否显示高亮 */
  showHighlights?: boolean;

  /** 搭配词组 */
  collocations?: Collocation[];

  /** 不清楚句子信息 */
  unclearInfo?: UnclearSentenceInfo;

  /** 单词/搭配是否显示可点击交互态 */
  interactiveWords?: boolean;

  /** Limit lookup interaction to rendered highlights/collocations when requested. */
  interactiveLookupScope?: "all" | "highlighted";

  /** Keep learning sentences in their authored paragraph's inline flow. */
  inline?: boolean;

  /** Use tighter vertical rhythm for standalone list sentence blocks. */
  compactSpacing?: boolean;

  /** Inline EPUB semantics relative to this sentence. */
  inlineSpans?: ContentInlineSpan[];
}

export interface ImageBlockProps {
  /** 图片 URL */
  src: string;

  /** Alt 文本 */
  alt?: string;

  /** 图片说明 */
  caption?: string;

  /** 点击回调 */
  onImageClick?: (src: string, alt?: string, caption?: string) => void;
}

export interface HeadingBlockProps extends ReadingTextLayout {
  /** 标题文本 */
  text: string;

  /** 标题级别 (1-4) */
  level: number;

  /** Inline EPUB semantics relative to the heading text. */
  inlineSpans?: ContentInlineSpan[];
}

export interface AudioSegmentBlockProps {
  /** Segment 数据 */
  segment: AudioSegment;

  /** 是否当前播放 */
  isActive: boolean;

  /** 词汇高亮集合 */
  highlightSet?: Set<string>;

  /** 学习高亮集合 */
  studyHighlightSet?: Set<string>;

  /** 是否显示高亮 */
  showHighlights?: boolean;

  /** 点击回调（跳转到该 segment） */
  onClick?: () => void;
}

// ============================================================
// Type Guards
// ============================================================

export function isTextContent(bundle: ContentBundle): boolean {
  return TEXT_SOURCE_TYPES.some((type) => type === bundle.source_type);
}

export function isAudioContent(bundle: ContentBundle): boolean {
  return ["podcast", "audiobook"].includes(bundle.source_type);
}

export function isComicContent(bundle: ContentBundle): boolean {
  return bundle.source_type === "comic";
}

export function hasAudioSegments(bundle: ContentBundle): boolean {
  return bundle.blocks.some((b) => b.type === "audio_segment");
}
