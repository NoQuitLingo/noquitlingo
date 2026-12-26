import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { authService } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  CheckCircle2,
  ChevronDown,
  ListChecks,
  Loader2,
  Trash2,
} from "lucide-react";
import type {
  BookmarkedSentence,
  LookupItem,
  UnclearMark,
} from "./useStudyBasket";
import type { QuickJumpBadge } from "./useQuickJump";
import {
  captureStudyBasketScroll,
  readStudyBasketPresentation,
  restoreStudyBasketScroll,
  STUDY_BASKET_GROUPS,
  writeStudyBasketPresentation,
  type StudyBasketPresentation,
  type StudyBasketSection,
} from "./studyBasketPresentation";
import { useModalFocus } from "../../hooks/useModalFocus";
import { getPodcastEpisodeRowClass } from "../../components/podcast/podcastEpisodeListStyles";
import { MEDIA_LIST_ROW_SPACING_CLASS } from "../../components/ui/mediaListRowStyles";
import {
  BackArrowIcon,
  ForwardArrowIcon,
  ForwardChevronIcon,
} from "../../components/ui/DirectionalIcons";

function formatStudyBasketTime(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }

  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

interface StudyBasketPanelProps {
  presentationKey?: string;
  presentationReady?: boolean;
  showStudySidebarDesktop: boolean;
  showStudySidebarMobile: boolean;
  openStudySidebarMobile: () => void;
  setShowStudySidebarDesktop: (value: boolean) => void;
  closeStudySidebarMobile: () => void;
  lastJumpPosition: { time: number; segmentIndex: number } | null;
  returnToLastJumpPosition: () => void;
  lookupItems: LookupItem[];
  removeLookupItem: (key: string) => void;
  bookmarkedSentences: BookmarkedSentence[];
  removeBookmarkedSentence: (key: string) => void;
  sortedUnclearMarks: UnclearMark[];
  focusTranscriptRevealOnDemand: boolean;
  revealedUnclearKeys: Set<string>;
  playUnclearMark: (params: {
    startTime: number;
    markedAtTime?: number;
    sentenceIndex: number;
    sentence?: string;
    playbackRate?: number;
  }) => void;
  incrementUnclearMarkJump: (key: string) => void;
  removeUnclearMark: (key: string) => void;
  toggleRevealUnclearSentence: (key: string) => void;
  jumpToSentence: (index: number) => void;
  defaultUnclearMarkRewindSeconds: number;
  showPodcastReviewAction?: boolean;
  canEnqueuePodcastReview?: boolean;
  isEnqueueingPodcastReview?: boolean;
  onEnqueuePodcastReview?: () => void;
  podcastReviewActionSlot?: ReactNode;
  podcastClipTrigger?: ReactNode;
  selectedStudyBasketItemKey?: string | null;
  selectStudyBasketItem?: (key: string) => void;
  activeSegmentIndex?: number;
  currentTime?: number;
}

type StudyBasketContentProps = Omit<
  StudyBasketPanelProps,
  | "showStudySidebarDesktop"
  | "showStudySidebarMobile"
  | "openStudySidebarMobile"
  | "setShowStudySidebarDesktop"
  | "closeStudySidebarMobile"
> & {
  selectedStudyBasketItemKey: string | null;
  selectStudyBasketItem: (key: string) => void;
  expandedGroups: StudyBasketPresentation["groups"];
  setSectionExpanded: (section: StudyBasketSection, expanded: boolean) => void;
  isScrolling?: boolean;
};

function hasStudyBasketItemKey(
  key: string | null | undefined,
  lookupItems: LookupItem[],
  bookmarkedSentences: BookmarkedSentence[],
  sortedUnclearMarks: UnclearMark[],
): boolean {
  if (!key) return false;
  return (
    lookupItems.some((item) => `lookup:${item.key}` === key) ||
    bookmarkedSentences.some((item) => `sentence:${item.key}` === key) ||
    sortedUnclearMarks.some((item) => `unclear:${item.key}` === key)
  );
}

interface NearestStudyBasketItemParams {
  activeSegmentIndex: number | undefined;
  currentTime: number | undefined;
  lookupItems: LookupItem[];
  bookmarkedSentences: BookmarkedSentence[];
  sortedUnclearMarks: UnclearMark[];
}

interface StudyBasketCandidate {
  key: string;
  score: number;
  tieBreaker: number;
  order: number;
}

const STUDY_BASKET_AUTO_FOCUS_UNCLEAR_TIME_WINDOW_SECONDS = 30;

function toFiniteNumber(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function getUnclearMarkTimeDistance(
  item: UnclearMark,
  currentTime: number,
): number {
  const start = toFiniteNumber(item.markedAtTime) ?? item.startTime;
  const end = toFiniteNumber(item.endTime) ?? start;
  if (currentTime >= start && currentTime <= end) return 0;
  return Math.min(Math.abs(currentTime - start), Math.abs(currentTime - end));
}

function isBetterStudyBasketCandidate(
  candidate: StudyBasketCandidate,
  current: StudyBasketCandidate | null,
): boolean {
  if (!current) return true;
  return (
    candidate.score < current.score ||
    (candidate.score === current.score &&
      (candidate.tieBreaker < current.tieBreaker ||
        (candidate.tieBreaker === current.tieBreaker &&
          candidate.order < current.order)))
  );
}

function getStudyBasketCandidateKey(
  candidate: StudyBasketCandidate | null,
): string | null {
  return candidate?.key ?? null;
}

export function getNearestStudyBasketItemKey({
  activeSegmentIndex,
  currentTime,
  lookupItems,
  bookmarkedSentences,
  sortedUnclearMarks,
}: NearestStudyBasketItemParams): string | null {
  const activeSegment = toFiniteNumber(activeSegmentIndex);
  const playbackTime = toFiniteNumber(currentTime);
  const hasActiveSegment = activeSegment != null && activeSegment >= 0;
  let bestCandidate: StudyBasketCandidate | null = null;

  const considerCandidate = (candidate: StudyBasketCandidate) => {
    if (isBetterStudyBasketCandidate(candidate, bestCandidate)) {
      bestCandidate = candidate;
    }
  };

  const pushSentenceCandidate = (
    key: string,
    sentenceIndex: number,
    order: number,
  ) => {
    const safeIndex = toFiniteNumber(sentenceIndex);
    if (!hasActiveSegment || safeIndex == null) return;
    considerCandidate({
      key,
      score: Math.abs(safeIndex - activeSegment),
      tieBreaker: Number.POSITIVE_INFINITY,
      order,
    });
  };

  lookupItems.forEach((item, index) => {
    pushSentenceCandidate(`lookup:${item.key}`, item.sentenceIndex, index);
  });

  bookmarkedSentences.forEach((item, index) => {
    pushSentenceCandidate(
      `sentence:${item.key}`,
      item.sentenceIndex,
      lookupItems.length + index,
    );
  });

  sortedUnclearMarks.forEach((item, index) => {
    const key = `unclear:${item.key}`;
    const order = lookupItems.length + bookmarkedSentences.length + index;
    const safeIndex = toFiniteNumber(item.sentenceIndex);
    const segmentDistance =
      hasActiveSegment && safeIndex != null
        ? Math.abs(safeIndex - activeSegment)
        : Number.POSITIVE_INFINITY;

    if (playbackTime != null) {
      const timeDistance = getUnclearMarkTimeDistance(item, playbackTime);
      if (timeDistance <= STUDY_BASKET_AUTO_FOCUS_UNCLEAR_TIME_WINDOW_SECONDS) {
        considerCandidate({
          key,
          score: timeDistance,
          tieBreaker: segmentDistance,
          order,
        });
      }
      return;
    }

    if (hasActiveSegment && safeIndex != null) {
      considerCandidate({
        key,
        score: segmentDistance,
        tieBreaker: Number.POSITIVE_INFINITY,
        order,
      });
    }
  });

  return getStudyBasketCandidateKey(bestCandidate);
}

export function getStudyBasketAutoScrollItemKey({
  activeSegmentIndex,
  currentTime,
  lookupItems,
  bookmarkedSentences,
  sortedUnclearMarks,
}: NearestStudyBasketItemParams): string | null {
  const activeSegment = toFiniteNumber(activeSegmentIndex);
  const playbackTime = toFiniteNumber(currentTime);
  const hasActiveSegment = activeSegment != null && activeSegment >= 0;

  if (playbackTime != null && sortedUnclearMarks.length > 0) {
    let bestCandidate: StudyBasketCandidate | null = null;
    sortedUnclearMarks.forEach((item, index) => {
      const safeIndex = toFiniteNumber(item.sentenceIndex);
      const candidate = {
        key: `unclear:${item.key}`,
        score: getUnclearMarkTimeDistance(item, playbackTime),
        tieBreaker:
          hasActiveSegment && safeIndex != null
            ? Math.abs(safeIndex - activeSegment)
            : Number.POSITIVE_INFINITY,
        order: lookupItems.length + bookmarkedSentences.length + index,
      };
      if (isBetterStudyBasketCandidate(candidate, bestCandidate)) {
        bestCandidate = candidate;
      }
    });
    return getStudyBasketCandidateKey(bestCandidate);
  }

  return getNearestStudyBasketItemKey({
    activeSegmentIndex,
    currentTime,
    lookupItems,
    bookmarkedSentences,
    sortedUnclearMarks,
  });
}

export function scrollStudyBasketItemIntoView(
  scrollRoot: HTMLElement | null,
  key: string | null,
  behavior: ScrollBehavior = "smooth",
): void {
  if (!key) return;
  const targetItem = scrollRoot?.querySelector<HTMLElement>(
    `[data-study-basket-item-key="${key}"]`,
  );
  targetItem?.scrollIntoView({ block: "center", behavior });
}

export function setStudyBasketScrollMode(
  scrollRoot: HTMLElement | null,
  isScrolling: boolean,
): boolean {
  if (!scrollRoot) return false;
  const wasScrolling = scrollRoot.dataset.studyBasketScrolling === "true";
  if (wasScrolling === isScrolling) return false;
  if (isScrolling) {
    scrollRoot.dataset.studyBasketScrolling = "true";
    return true;
  }
  delete scrollRoot.dataset.studyBasketScrolling;
  return true;
}

type StudyBasketActionScheduler = (callback: () => void) => void;

const defaultStudyBasketActionScheduler: StudyBasketActionScheduler = (
  callback,
) => {
  if (typeof window !== "undefined" && window.requestAnimationFrame) {
    scheduleStudyBasketActionAfterPaint(callback, window.requestAnimationFrame);
    return;
  }
  callback();
};

export function scheduleStudyBasketActionAfterPaint(
  callback: () => void,
  scheduleFrame: StudyBasketActionScheduler,
): void {
  scheduleFrame(() => {
    scheduleFrame(callback);
  });
}

export function runStudyBasketSelection(
  selectStudyBasketItem: (key: string) => void,
  key: string,
  action: () => void,
  schedule: StudyBasketActionScheduler = defaultStudyBasketActionScheduler,
): void {
  selectStudyBasketItem(key);
  schedule(action);
}

export function areStudyBasketPanelPropsEqual(
  prev: StudyBasketPanelProps,
  next: StudyBasketPanelProps,
): boolean {
  return (
    prev.presentationKey === next.presentationKey &&
    prev.presentationReady === next.presentationReady &&
    prev.showStudySidebarDesktop === next.showStudySidebarDesktop &&
    prev.showStudySidebarMobile === next.showStudySidebarMobile &&
    prev.lastJumpPosition === next.lastJumpPosition &&
    prev.lookupItems === next.lookupItems &&
    prev.bookmarkedSentences === next.bookmarkedSentences &&
    prev.sortedUnclearMarks === next.sortedUnclearMarks &&
    prev.focusTranscriptRevealOnDemand === next.focusTranscriptRevealOnDemand &&
    prev.revealedUnclearKeys === next.revealedUnclearKeys &&
    prev.defaultUnclearMarkRewindSeconds ===
      next.defaultUnclearMarkRewindSeconds &&
    prev.showPodcastReviewAction === next.showPodcastReviewAction &&
    prev.canEnqueuePodcastReview === next.canEnqueuePodcastReview &&
    prev.isEnqueueingPodcastReview === next.isEnqueueingPodcastReview &&
    prev.podcastReviewActionSlot === next.podcastReviewActionSlot &&
    prev.podcastClipTrigger === next.podcastClipTrigger &&
    prev.selectedStudyBasketItemKey === next.selectedStudyBasketItemKey
  );
}

interface PodcastReviewActionProps {
  canEnqueuePodcastReview: boolean;
  isEnqueueingPodcastReview: boolean;
  onEnqueuePodcastReview?: () => void;
}

function PodcastReviewAction({
  canEnqueuePodcastReview,
  isEnqueueingPodcastReview,
  onEnqueuePodcastReview,
}: PodcastReviewActionProps) {
  const { t } = useI18n();
  return (
    <div className="space-y-1.5">
      <div className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-[0.18em] text-text-muted">
        <CheckCircle2 className="h-3 w-3 text-action-primary-bg/80" />
        {t("player:basket.reviewQueue")}
      </div>
      <button
        type="button"
        onClick={() => onEnqueuePodcastReview?.()}
        disabled={!canEnqueuePodcastReview || isEnqueueingPodcastReview}
        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-action-primary-bg/35 bg-action-primary-bg/10 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-action-primary-bg transition-colors hover:border-action-primary-bg/45 hover:bg-action-primary-bg/15 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isEnqueueingPodcastReview ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5" />
        )}
        {t("player:basket.addPodcastReview")}
      </button>
      {!canEnqueuePodcastReview && !isEnqueueingPodcastReview && (
        <p className="text-[11px] leading-relaxed text-text-muted">
          {t("player:basket.markFirst")}
        </p>
      )}
    </div>
  );
}

export function getStudyBasketSectionStyle() {
  return {
    contain: "layout paint style",
  };
}

const STUDY_BASKET_SECTION_HEADING_CLASS =
  "flex w-full items-center justify-between gap-2 rounded text-start text-[11px] uppercase tracking-wider text-text-muted transition-colors hover:text-text-secondary lg:sticky lg:top-0 lg:z-10 lg:min-h-8 lg:rounded-none lg:border-b lg:border-border lg:bg-surface-card lg:px-3";
const STUDY_BASKET_EMPTY_CLASS = "py-3 text-xs text-text-muted lg:px-3";

export function getStudyBasketItemStyle(estimatedBlockSize = 88) {
  const safeBlockSize = Math.max(1, Math.floor(estimatedBlockSize));
  return {
    contain: "layout paint style",
    contentVisibility: "auto" as const,
    containIntrinsicSize: `auto ${safeBlockSize}px`,
  };
}

export function getStudyBasketItemCardClass(
  isSelected: boolean,
  _isScrolling = false,
) {
  return `${getPodcastEpisodeRowClass(isSelected)} ${MEDIA_LIST_ROW_SPACING_CLASS} cursor-pointer lg:px-3`;
}

export function getStudyBasketActionButtonClass(_isScrolling = false) {
  return "h-7 px-2 rounded border border-border text-[11px] leading-none text-text-secondary hover:text-text-primary hover:bg-surface-raisedHover";
}

interface LookupStudyBasketCardProps {
  item: LookupItem;
  isSelected: boolean;
  isScrolling: boolean;
  selectStudyBasketItem: (key: string) => void;
  jumpToSentence: (index: number) => void;
  removeLookupItem: (key: string) => void;
}

const LookupStudyBasketCard = memo(function LookupStudyBasketCard({
  item,
  isSelected,
  isScrolling,
  selectStudyBasketItem,
  jumpToSentence,
  removeLookupItem,
}: LookupStudyBasketCardProps) {
  const { t } = useI18n();
  const selectionKey = `lookup:${item.key}`;
  return (
    <div
      data-study-basket-item-key={selectionKey}
      data-study-basket-hover-target="true"
      onClick={() =>
        runStudyBasketSelection(selectStudyBasketItem, selectionKey, () =>
          jumpToSentence(item.sentenceIndex),
        )
      }
      data-selected-study-basket-item={isSelected}
      style={getStudyBasketItemStyle(76)}
      className={getStudyBasketItemCardClass(isSelected, isScrolling)}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-text-primary font-medium truncate">
          {item.text}
        </span>
        <button
          onClick={(event) => {
            event.stopPropagation();
            removeLookupItem(item.key);
          }}
          className="text-text-muted hover:text-status-error-fg"
          title={t("player:basket.removeLookup")}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="text-[10px] text-text-muted mt-1 line-clamp-2">
        {item.sentence || t("player:basket.noContextSentence")}
      </div>
    </div>
  );
});

interface SentenceStudyBasketCardProps {
  item: BookmarkedSentence;
  isSelected: boolean;
  isScrolling: boolean;
  selectStudyBasketItem: (key: string) => void;
  jumpToSentence: (index: number) => void;
  removeBookmarkedSentence: (key: string) => void;
}

const SentenceStudyBasketCard = memo(function SentenceStudyBasketCard({
  item,
  isSelected,
  isScrolling,
  selectStudyBasketItem,
  jumpToSentence,
  removeBookmarkedSentence,
}: SentenceStudyBasketCardProps) {
  const { t } = useI18n();
  const selectionKey = `sentence:${item.key}`;
  return (
    <div
      data-study-basket-item-key={selectionKey}
      data-study-basket-hover-target="true"
      onClick={() =>
        runStudyBasketSelection(selectStudyBasketItem, selectionKey, () =>
          jumpToSentence(item.sentenceIndex),
        )
      }
      data-selected-study-basket-item={isSelected}
      style={getStudyBasketItemStyle(88)}
      className={getStudyBasketItemCardClass(isSelected, isScrolling)}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm text-text-secondary leading-snug">
          {item.sentence}
        </p>
        <button
          onClick={(event) => {
            event.stopPropagation();
            removeBookmarkedSentence(item.key);
          }}
          className="text-text-muted hover:text-status-error-fg mt-0.5"
          title={t("player:basket.removeSentence")}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

interface UnclearStudyBasketCardProps {
  item: UnclearMark;
  isSelected: boolean;
  isScrolling: boolean;
  showSentence: boolean;
  focusTranscriptRevealOnDemand: boolean;
  selectStudyBasketItem: (key: string) => void;
  playUnclearMark: StudyBasketPanelProps["playUnclearMark"];
  incrementUnclearMarkJump: (key: string) => void;
  removeUnclearMark: (key: string) => void;
  toggleRevealUnclearSentence: (key: string) => void;
}

const UnclearStudyBasketCard = memo(function UnclearStudyBasketCard({
  item,
  isSelected,
  isScrolling,
  showSentence,
  focusTranscriptRevealOnDemand,
  selectStudyBasketItem,
  playUnclearMark,
  incrementUnclearMarkJump,
  removeUnclearMark,
  toggleRevealUnclearSentence,
}: UnclearStudyBasketCardProps) {
  const { formatter, t } = useI18n();
  const selectionKey = `unclear:${item.key}`;
  const play = (playbackRate?: number) => {
    incrementUnclearMarkJump(item.key);
    playUnclearMark({
      startTime: item.startTime,
      markedAtTime: item.markedAtTime,
      sentenceIndex: item.sentenceIndex,
      sentence: item.sentence,
      playbackRate,
    });
  };

  return (
    <div
      data-study-basket-item-key={selectionKey}
      data-study-basket-hover-target="true"
      onClick={() =>
        runStudyBasketSelection(selectStudyBasketItem, selectionKey, () =>
          play(),
        )
      }
      data-selected-study-basket-item={isSelected}
      style={getStudyBasketItemStyle(showSentence ? 148 : 104)}
      className={getStudyBasketItemCardClass(isSelected, isScrolling)}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="flex min-w-0 items-center gap-1 whitespace-nowrap text-[11px] text-text-muted font-mono">
          <span>#{item.sentenceIndex}</span>
          <span>·</span>
          <span>
            {formatStudyBasketTime(item.markedAtTime ?? item.startTime)}
          </span>
          <span>·</span>
          <span>
            {t("player:basket.markCount", {
              count: formatter.formatNumber(item.markCount),
            })}
          </span>
          <span>·</span>
          <span className="whitespace-nowrap">
            {t("player:basket.jumpCount", {
              count: formatter.formatNumber(item.jumpCount),
            })}
          </span>
        </span>
        <button
          onClick={(event) => {
            event.stopPropagation();
            removeUnclearMark(item.key);
          }}
          className="shrink-0 text-text-muted hover:text-status-error-fg"
          title={t("player:basket.markResolved")}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {showSentence && (
        <p className="mt-1 text-sm text-text-secondary leading-snug">
          {item.sentence || t("player:basket.noTranscriptText")}
        </p>
      )}

      <div className="mt-2 flex items-center gap-1.5">
        <button
          onClick={(event) => {
            event.stopPropagation();
            play();
          }}
          className={getStudyBasketActionButtonClass(isScrolling)}
        >
          {t("player:actions.play")}
        </button>
        <button
          onClick={(event) => {
            event.stopPropagation();
            play(0.8);
          }}
          className={getStudyBasketActionButtonClass(isScrolling)}
        >
          0.8x
        </button>
        <button
          onClick={(event) => {
            event.stopPropagation();
            play(0.6);
          }}
          className={getStudyBasketActionButtonClass(isScrolling)}
        >
          0.6x
        </button>
        {focusTranscriptRevealOnDemand && (
          <button
            aria-label={t(
              showSentence
                ? "player:transcript.hideUnclear"
                : "player:transcript.showUnclear",
            )}
            onClick={(event) => {
              event.stopPropagation();
              toggleRevealUnclearSentence(item.key);
            }}
            className={getStudyBasketActionButtonClass(isScrolling)}
          >
            {showSentence
              ? t("player:transcript.mask")
              : t("player:transcript.show")}
          </button>
        )}
      </div>
    </div>
  );
});

const STUDY_BASKET_SECTIONS = [
  ["lookup", "player:basket.lookupsCount"],
  ["sentence", "player:basket.savedSentencesCount"],
  ["unclear", "player:basket.unclearMarksCount"],
] as const;

function StudyBasketSectionJumps({
  counts,
  scrollRef,
}: {
  counts: Record<StudyBasketSection, number>;
  scrollRef: { current: HTMLDivElement | null };
}) {
  const { formatter, t } = useI18n();
  if (!counts.lookup && !counts.sentence && !counts.unclear) return null;
  return (
    <nav
      aria-label={t("player:basket.title")}
      className="flex shrink-0 flex-wrap gap-1 border-b border-border px-3 py-2"
    >
      {STUDY_BASKET_SECTIONS.map(([section, label]) => (
        <button
          key={section}
          type="button"
          onClick={() => {
            const scroller = scrollRef.current;
            const group = scroller?.querySelector(
              `[data-study-basket-section="${section}"]`,
            );
            if (!scroller || !group) return;
            group.querySelector("button")?.focus({ preventScroll: true });
            scroller.scrollTop +=
              group.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top;
          }}
          className="rounded border border-border px-2 py-1 text-xs text-text-secondary hover:bg-surface-raisedHover focus-visible:outline focus-visible:outline-2"
        >
          {t(label, { count: formatter.formatNumber(counts[section]) })}
        </button>
      ))}
    </nav>
  );
}

const StudyBasketContent = memo(function StudyBasketContent({
  lastJumpPosition,
  returnToLastJumpPosition,
  lookupItems,
  removeLookupItem,
  bookmarkedSentences,
  removeBookmarkedSentence,
  sortedUnclearMarks,
  focusTranscriptRevealOnDemand,
  revealedUnclearKeys,
  playUnclearMark,
  incrementUnclearMarkJump,
  removeUnclearMark,
  toggleRevealUnclearSentence,
  jumpToSentence,
  defaultUnclearMarkRewindSeconds,
  selectedStudyBasketItemKey,
  selectStudyBasketItem,
  expandedGroups,
  setSectionExpanded,
  isScrolling = false,
}: StudyBasketContentProps) {
  const { formatter, t } = useI18n();
  const {
    lookup: lookupsExpanded,
    sentence: savedSentencesExpanded,
    unclear: unclearMarksExpanded,
  } = expandedGroups;

  return (
    <>
      {lastJumpPosition && (
        <button
          onClick={returnToLastJumpPosition}
          className={`w-full px-2 py-1.5 rounded border border-border bg-surface-card text-xs text-text-secondary ${
            isScrolling ? "" : "hover:bg-surface-raisedHover"
          }`}
        >
          {t("player:basket.backToPrevious")}
        </button>
      )}

      <section
        data-study-basket-section="lookup"
        className="lg:-mx-3"
        style={getStudyBasketSectionStyle()}
      >
        <button
          type="button"
          onClick={() => setSectionExpanded("lookup", !lookupsExpanded)}
          aria-expanded={lookupsExpanded}
          className={STUDY_BASKET_SECTION_HEADING_CLASS}
        >
          <span>
            {t("player:basket.lookupsCount", {
              count: formatter.formatNumber(lookupItems.length),
            })}
          </span>
          {lookupsExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ForwardChevronIcon
              className="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
          )}
        </button>
        {lookupsExpanded && (
          <>
            {lookupItems.map((item) => (
              <LookupStudyBasketCard
                key={item.key}
                item={item}
                isSelected={selectedStudyBasketItemKey === `lookup:${item.key}`}
                isScrolling={isScrolling}
                selectStudyBasketItem={selectStudyBasketItem}
                jumpToSentence={jumpToSentence}
                removeLookupItem={removeLookupItem}
              />
            ))}
            {lookupItems.length === 0 && (
              <div className={STUDY_BASKET_EMPTY_CLASS}>
                {t("player:transcript.clickWordsHint")}
              </div>
            )}
          </>
        )}
      </section>

      <section
        data-study-basket-section="sentence"
        className="lg:-mx-3 lg:!mt-0"
        style={getStudyBasketSectionStyle()}
      >
        <button
          type="button"
          onClick={() =>
            setSectionExpanded("sentence", !savedSentencesExpanded)
          }
          aria-expanded={savedSentencesExpanded}
          className={STUDY_BASKET_SECTION_HEADING_CLASS}
        >
          <span>
            {t("player:basket.savedSentencesCount", {
              count: formatter.formatNumber(bookmarkedSentences.length),
            })}
          </span>
          {savedSentencesExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ForwardChevronIcon
              className="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
          )}
        </button>
        {savedSentencesExpanded && (
          <>
            {bookmarkedSentences.map((item) => (
              <SentenceStudyBasketCard
                key={item.key}
                item={item}
                isSelected={
                  selectedStudyBasketItemKey === `sentence:${item.key}`
                }
                isScrolling={isScrolling}
                selectStudyBasketItem={selectStudyBasketItem}
                jumpToSentence={jumpToSentence}
                removeBookmarkedSentence={removeBookmarkedSentence}
              />
            ))}
            {bookmarkedSentences.length === 0 && (
              <div className={STUDY_BASKET_EMPTY_CLASS}>
                {t("player:basket.bookmarkHint")}
              </div>
            )}
          </>
        )}
      </section>

      <section
        data-study-basket-section="unclear"
        className="lg:-mx-3 lg:!mt-0"
        style={getStudyBasketSectionStyle()}
      >
        <button
          type="button"
          onClick={() => setSectionExpanded("unclear", !unclearMarksExpanded)}
          aria-expanded={unclearMarksExpanded}
          className={STUDY_BASKET_SECTION_HEADING_CLASS}
        >
          <span>
            {t("player:basket.unclearMarksCount", {
              count: formatter.formatNumber(sortedUnclearMarks.length),
            })}
          </span>
          {unclearMarksExpanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ForwardChevronIcon
              className="h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
          )}
        </button>
        {unclearMarksExpanded && (
          <>
            {sortedUnclearMarks.map((item) => {
              const showSentence =
                !focusTranscriptRevealOnDemand ||
                revealedUnclearKeys.has(item.key);
              return (
                <UnclearStudyBasketCard
                  key={item.key}
                  item={item}
                  isSelected={
                    selectedStudyBasketItemKey === `unclear:${item.key}`
                  }
                  isScrolling={isScrolling}
                  showSentence={showSentence}
                  focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
                  selectStudyBasketItem={selectStudyBasketItem}
                  playUnclearMark={playUnclearMark}
                  incrementUnclearMarkJump={incrementUnclearMarkJump}
                  removeUnclearMark={removeUnclearMark}
                  toggleRevealUnclearSentence={toggleRevealUnclearSentence}
                />
              );
            })}
            {sortedUnclearMarks.length === 0 && (
              <div className={STUDY_BASKET_EMPTY_CLASS}>
                {t("player:basket.desktopMarkHint", {
                  seconds: formatter.formatNumber(
                    defaultUnclearMarkRewindSeconds,
                  ),
                })}
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
});

export const StudyBasketPanel = memo(function StudyBasketPanel({
  presentationKey,
  presentationReady = true,
  showStudySidebarDesktop,
  showStudySidebarMobile,
  openStudySidebarMobile,
  setShowStudySidebarDesktop,
  closeStudySidebarMobile,
  lastJumpPosition,
  returnToLastJumpPosition,
  lookupItems,
  removeLookupItem,
  bookmarkedSentences,
  removeBookmarkedSentence,
  sortedUnclearMarks,
  focusTranscriptRevealOnDemand,
  revealedUnclearKeys,
  playUnclearMark,
  incrementUnclearMarkJump,
  removeUnclearMark,
  toggleRevealUnclearSentence,
  jumpToSentence,
  defaultUnclearMarkRewindSeconds,
  showPodcastReviewAction = false,
  canEnqueuePodcastReview = false,
  isEnqueueingPodcastReview = false,
  onEnqueuePodcastReview,
  podcastReviewActionSlot,
  podcastClipTrigger,
  selectedStudyBasketItemKey: controlledSelectedStudyBasketItemKey,
  selectStudyBasketItem: controlledSelectStudyBasketItem,
  activeSegmentIndex,
  currentTime,
}: StudyBasketPanelProps) {
  const { t } = useI18n();
  const [localSelectedStudyBasketItemKey, setLocalSelectedStudyBasketItemKey] =
    useState<string | null>(null);
  const selectedStudyBasketItemKey =
    controlledSelectedStudyBasketItemKey ?? localSelectedStudyBasketItemKey;
  const resolvedSelectStudyBasketItem =
    controlledSelectStudyBasketItem ?? setLocalSelectedStudyBasketItemKey;
  const desktopDrawerScrollRef = useRef<HTMLDivElement | null>(null);
  const mobileDrawerScrollRef = useRef<HTMLDivElement | null>(null);
  const desktopDrawerScrollStopTimerRef = useRef<number | null>(null);
  const restoringDesktopScrollRef = useRef<HTMLDivElement | null>(null);
  const previousDesktopOpenRef = useRef(showStudySidebarDesktop);
  const previousMobileOpenRef = useRef(showStudySidebarMobile);
  const previousSelectedStudyBasketItemKeyRef = useRef(
    selectedStudyBasketItemKey,
  );
  const pendingAutoFocusDrawerRef = useRef<"desktop" | "mobile" | null>(null);
  const [savedView] = useState(() =>
    readStudyBasketPresentation(presentationKey),
  );
  const [expandedGroups, setExpandedGroups] = useState(
    savedView?.groups ?? STUDY_BASKET_GROUPS,
  );
  const view = useRef<StudyBasketPresentation>(
    savedView ?? {
      groups: STUDY_BASKET_GROUPS,
      selectedKey: null,
      scrollTop: 0,
      scrollAnchor: null,
    },
  );
  const lastSaved = useRef(savedView);
  const [admissionCurrent] = useState(() =>
    authService.captureLocalAdmissionGuard(),
  );
  const saveView = useCallback(() => {
    if (
      !presentationKey ||
      !admissionCurrent() ||
      lastSaved.current === view.current
    )
      return;
    writeStudyBasketPresentation(presentationKey, view.current);
    lastSaved.current = view.current;
  }, [admissionCurrent, presentationKey]);
  const setSectionExpanded = useCallback(
    (section: StudyBasketSection, expanded: boolean) => {
      if (view.current.groups[section] === expanded) return;
      const groups = { ...view.current.groups, [section]: expanded };
      view.current = { ...view.current, groups };
      setExpandedGroups(groups);
      saveView();
    },
    [saveView],
  );
  const rememberScroll = (root: HTMLDivElement | null) => {
    if (
      presentationKey &&
      presentationReady &&
      root &&
      root !== restoringDesktopScrollRef.current &&
      root.scrollTop !== view.current.scrollTop
    ) {
      view.current = {
        ...view.current,
        scrollTop: root.scrollTop,
        scrollAnchor: null,
      };
    }
  };
  const rememberDesktopScroll = useCallback(() => {
    const root = desktopDrawerScrollRef.current;
    if (
      !presentationKey ||
      !presentationReady ||
      !root?.clientHeight ||
      root === restoringDesktopScrollRef.current ||
      pendingAutoFocusDrawerRef.current === "desktop"
    ) {
      return;
    }
    view.current = { ...view.current, ...captureStudyBasketScroll(root) };
  }, [presentationKey, presentationReady]);

  const hasSelectedStudyBasketItem = useMemo(
    () =>
      hasStudyBasketItemKey(
        selectedStudyBasketItemKey,
        lookupItems,
        bookmarkedSentences,
        sortedUnclearMarks,
      ),
    [
      selectedStudyBasketItemKey,
      lookupItems,
      bookmarkedSentences,
      sortedUnclearMarks,
    ],
  );

  useEffect(() => {
    if (controlledSelectedStudyBasketItemKey !== undefined) return;
    if (selectedStudyBasketItemKey && !hasSelectedStudyBasketItem) {
      setLocalSelectedStudyBasketItemKey(null);
    }
  }, [
    controlledSelectedStudyBasketItemKey,
    hasSelectedStudyBasketItem,
    selectedStudyBasketItemKey,
  ]);

  useLayoutEffect(() => {
    const selectedStudyBasketItemChanged =
      previousSelectedStudyBasketItemKeyRef.current !==
      selectedStudyBasketItemKey;
    previousSelectedStudyBasketItemKeyRef.current = selectedStudyBasketItemKey;
    if (selectedStudyBasketItemChanged && hasSelectedStudyBasketItem) {
      restoringDesktopScrollRef.current = null;
      view.current = {
        ...view.current,
        selectedKey: selectedStudyBasketItemKey,
      };
      const group = STUDY_BASKET_SECTIONS.find(([section]) =>
        selectedStudyBasketItemKey?.startsWith(`${section}:`),
      );
      if (group) setSectionExpanded(group[0], true);
      saveView();
    }
    if (
      (previousDesktopOpenRef.current && !showStudySidebarDesktop) ||
      (previousMobileOpenRef.current && !showStudySidebarMobile)
    )
      saveView();
    const desktopOpened =
      showStudySidebarDesktop && !previousDesktopOpenRef.current;
    const mobileOpened =
      showStudySidebarMobile && !previousMobileOpenRef.current;
    previousDesktopOpenRef.current = showStudySidebarDesktop;
    previousMobileOpenRef.current = showStudySidebarMobile;

    if (desktopOpened) {
      pendingAutoFocusDrawerRef.current = "desktop";
    } else if (mobileOpened) {
      pendingAutoFocusDrawerRef.current = "mobile";
    }

    const pendingDrawer = pendingAutoFocusDrawerRef.current;
    if (!pendingDrawer) return;
    if (
      (pendingDrawer === "desktop" && !showStudySidebarDesktop) ||
      (pendingDrawer === "mobile" && !showStudySidebarMobile)
    ) {
      pendingAutoFocusDrawerRef.current = null;
      return;
    }

    const preserveSelectedKeyboardTarget =
      hasSelectedStudyBasketItem && selectedStudyBasketItemChanged;
    const scrollRoot =
      pendingDrawer === "desktop"
        ? desktopDrawerScrollRef.current
        : mobileDrawerScrollRef.current;
    if (
      presentationKey &&
      lastSaved.current &&
      !preserveSelectedKeyboardTarget
    ) {
      if (!presentationReady) return;
      const savedPosition = view.current;
      const { selectedKey } = savedPosition;
      if (
        selectedKey &&
        hasStudyBasketItemKey(
          selectedKey,
          lookupItems,
          bookmarkedSentences,
          sortedUnclearMarks,
        )
      ) {
        // Restoration is not a new selection: respect a deliberately folded
        // group and never jump the playing audio to this entry.
        previousSelectedStudyBasketItemKeyRef.current = selectedKey;
        resolvedSelectStudyBasketItem(selectedKey);
      }
      if (scrollRoot) {
        if (pendingDrawer === "desktop") {
          restoreStudyBasketScroll(scrollRoot, savedPosition);
          if (savedPosition.scrollAnchor) {
            // Chromium can keep the estimated heights until the drawer slides
            // onscreen. Keep the anchor aligned through that transition.
            restoringDesktopScrollRef.current = scrollRoot;
            const alignAfterLayout = () => {
              if (restoringDesktopScrollRef.current !== scrollRoot) return;
              if (desktopDrawerScrollRef.current === scrollRoot) {
                restoreStudyBasketScroll(scrollRoot, savedPosition);
                if (
                  scrollRoot.parentElement
                    ?.getAnimations?.()
                    .some(
                      (animation) =>
                        (animation.pending ||
                          animation.playState === "running") &&
                        Number.isFinite(
                          animation.effect?.getComputedTiming().endTime,
                        ),
                    )
                ) {
                  window.requestAnimationFrame(alignAfterLayout);
                  return;
                }
              }
              restoringDesktopScrollRef.current = null;
            };
            scheduleStudyBasketActionAfterPaint(
              alignAfterLayout,
              window.requestAnimationFrame,
            );
          }
        } else {
          scrollRoot.scrollTop = savedPosition.scrollTop;
        }
      }
      pendingAutoFocusDrawerRef.current = null;
      return;
    }
    const nextScrollKey = preserveSelectedKeyboardTarget
      ? selectedStudyBasketItemKey
      : getStudyBasketAutoScrollItemKey({
          activeSegmentIndex,
          currentTime,
          lookupItems,
          bookmarkedSentences,
          sortedUnclearMarks,
        });
    if (!nextScrollKey) return;

    const nextSelectedKey = preserveSelectedKeyboardTarget
      ? selectedStudyBasketItemKey
      : getNearestStudyBasketItemKey({
          activeSegmentIndex,
          currentTime,
          lookupItems,
          bookmarkedSentences,
          sortedUnclearMarks,
        });

    if (nextSelectedKey === nextScrollKey) {
      resolvedSelectStudyBasketItem(nextSelectedKey);
    }
    scheduleStudyBasketActionAfterPaint(() => {
      scrollStudyBasketItemIntoView(
        scrollRoot,
        nextScrollKey,
        preserveSelectedKeyboardTarget ? "smooth" : "auto",
      );
    }, window.requestAnimationFrame);
    pendingAutoFocusDrawerRef.current = null;
  }, [
    activeSegmentIndex,
    bookmarkedSentences,
    currentTime,
    hasSelectedStudyBasketItem,
    lookupItems,
    presentationKey,
    presentationReady,
    resolvedSelectStudyBasketItem,
    saveView,
    selectedStudyBasketItemKey,
    setSectionExpanded,
    showStudySidebarDesktop,
    showStudySidebarMobile,
    sortedUnclearMarks,
  ]);

  useEffect(() => {
    return () => {
      if (desktopDrawerScrollStopTimerRef.current != null) {
        window.clearTimeout(desktopDrawerScrollStopTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!presentationKey) return;
    const saveOnPageHide = () => {
      rememberDesktopScroll();
      saveView();
    };
    window.addEventListener("pagehide", saveOnPageHide);
    return () => {
      window.removeEventListener("pagehide", saveOnPageHide);
      saveView();
    };
  }, [presentationKey, rememberDesktopScroll, saveView]);

  const cancelDesktopScrollRestore = () => {
    restoringDesktopScrollRef.current = null;
  };
  const handleDesktopDrawerScroll = () => {
    const scrollRoot = desktopDrawerScrollRef.current;
    rememberScroll(scrollRoot);
    setStudyBasketScrollMode(scrollRoot, true);
    if (desktopDrawerScrollStopTimerRef.current != null) {
      window.clearTimeout(desktopDrawerScrollStopTimerRef.current);
    }
    desktopDrawerScrollStopTimerRef.current = window.setTimeout(() => {
      desktopDrawerScrollStopTimerRef.current = null;
      setStudyBasketScrollMode(scrollRoot, false);
      if (desktopDrawerScrollRef.current === scrollRoot) {
        rememberDesktopScroll();
      }
    }, 140);
  };

  const sectionCounts = {
    lookup: lookupItems.length,
    sentence: bookmarkedSentences.length,
    unclear: sortedUnclearMarks.length,
  };

  return (
    <>
      {!showStudySidebarDesktop && (
        <button
          onClick={() => setShowStudySidebarDesktop(true)}
          className="hidden lg:flex fixed end-0 top-1/2 -translate-y-1/2 z-50 flex-col items-center gap-1 rounded-s-2xl border border-e-0 border-border bg-surface-card px-2 py-2 text-[10px] text-text-secondary shadow-lg hover:text-text-primary hover:bg-surface-raisedHover transition-colors"
          title={t("player:basket.expand")}
        >
          <ListChecks className="w-4 h-4" />
          <BackArrowIcon className="w-4 h-4" />
        </button>
      )}

      <aside
        data-study-basket-panel="desktop"
        className={`hidden lg:flex fixed end-0 top-[calc(var(--noquitlingo-titlebar-height,0px)+0.75rem)] bottom-4 z-50 w-72 max-w-[90vw] rounded-s-2xl border border-e-0 border-border bg-surface-card flex-col overflow-hidden shadow-xl transition-[transform,opacity] duration-200 ${
          showStudySidebarDesktop
            ? "translate-x-0 opacity-100"
            : "opacity-0 pointer-events-none ltr:translate-x-full rtl:-translate-x-full"
        }`}
        aria-label={t("player:basket.title")}
        aria-hidden={!showStudySidebarDesktop}
        inert={!showStudySidebarDesktop}
      >
        <div className="p-3 border-b border-border space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="min-w-0 text-sm font-semibold text-text-primary">
              {t("player:basket.title")}
            </h2>
            <div className="flex shrink-0 items-center gap-1">
              {podcastClipTrigger}
              <button
                onClick={() => {
                  rememberDesktopScroll();
                  setShowStudySidebarDesktop(false);
                }}
                className="inline-flex items-center justify-center rounded border border-border h-7 w-7 text-text-muted hover:text-text-primary hover:bg-surface-raisedHover transition-colors"
                title={t("player:basket.collapse")}
              >
                <ForwardArrowIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          {podcastReviewActionSlot ??
            (showPodcastReviewAction && (
              <PodcastReviewAction
                canEnqueuePodcastReview={canEnqueuePodcastReview}
                isEnqueueingPodcastReview={isEnqueueingPodcastReview}
                onEnqueuePodcastReview={onEnqueuePodcastReview}
              />
            ))}
        </div>

        {showStudySidebarDesktop && (
          <div
            ref={desktopDrawerScrollRef}
            data-study-basket-scroll="desktop"
            className="min-h-0 space-y-4 overflow-y-scroll overscroll-y-contain px-3 pb-3 pt-0 custom-scrollbar"
            style={{ contain: "layout paint", scrollbarGutter: "stable" }}
            onKeyDownCapture={cancelDesktopScrollRestore}
            onPointerDownCapture={cancelDesktopScrollRestore}
            onWheelCapture={cancelDesktopScrollRestore}
            onScroll={handleDesktopDrawerScroll}
          >
            <StudyBasketContent
              lastJumpPosition={lastJumpPosition}
              returnToLastJumpPosition={returnToLastJumpPosition}
              lookupItems={lookupItems}
              removeLookupItem={removeLookupItem}
              bookmarkedSentences={bookmarkedSentences}
              removeBookmarkedSentence={removeBookmarkedSentence}
              sortedUnclearMarks={sortedUnclearMarks}
              focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
              revealedUnclearKeys={revealedUnclearKeys}
              playUnclearMark={playUnclearMark}
              incrementUnclearMarkJump={incrementUnclearMarkJump}
              removeUnclearMark={removeUnclearMark}
              toggleRevealUnclearSentence={toggleRevealUnclearSentence}
              jumpToSentence={jumpToSentence}
              defaultUnclearMarkRewindSeconds={defaultUnclearMarkRewindSeconds}
              selectedStudyBasketItemKey={selectedStudyBasketItemKey}
              selectStudyBasketItem={resolvedSelectStudyBasketItem}
              expandedGroups={expandedGroups}
              setSectionExpanded={setSectionExpanded}
            />
          </div>
        )}
      </aside>

      {showStudySidebarMobile && (
        <button
          onClick={closeStudySidebarMobile}
          className="lg:hidden fixed inset-0 z-40 bg-text-primary/20"
          aria-label={t("player:basket.close")}
        />
      )}

      <button
        onClick={openStudySidebarMobile}
        className={`lg:hidden fixed end-0 top-1/2 -translate-y-1/2 z-50 inline-flex flex-col items-center gap-1 rounded-s-2xl border border-e-0 border-border bg-surface-card/95 px-2 py-2 text-[10px] text-text-secondary shadow-lg backdrop-blur-sm transition-all ${
          showStudySidebarMobile
            ? "opacity-0 pointer-events-none"
            : "opacity-100"
        }`}
        title={t("player:basket.open")}
      >
        <ListChecks className="w-4 h-4" />
        <BackArrowIcon className="w-4 h-4" />
      </button>

      <aside
        data-study-basket-panel="mobile"
        className={`lg:hidden fixed inset-x-0 bottom-0 z-50 max-h-[80vh] rounded-t-2xl border-x border-t border-border bg-surface-card/95 shadow-2xl backdrop-blur-xl flex flex-col overflow-hidden transition-transform duration-200 ${
          showStudySidebarMobile
            ? "translate-y-0"
            : "translate-y-[110%] pointer-events-none"
        }`}
        aria-hidden={!showStudySidebarMobile}
        inert={!showStudySidebarMobile}
      >
        <div className="p-3 border-b border-border space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-xs uppercase tracking-widest text-text-muted font-mono">
              {t("player:basket.title")}
            </h2>
            <div className="flex items-center gap-2">
              {podcastClipTrigger}
              <button
                onClick={closeStudySidebarMobile}
                aria-label={t("player:basket.close")}
                className="text-text-muted hover:text-text-primary"
              >
                <BackArrowIcon className="w-4 h-4" />
              </button>
            </div>
          </div>
          {podcastReviewActionSlot ??
            (showPodcastReviewAction && (
              <PodcastReviewAction
                canEnqueuePodcastReview={canEnqueuePodcastReview}
                isEnqueueingPodcastReview={isEnqueueingPodcastReview}
                onEnqueuePodcastReview={onEnqueuePodcastReview}
              />
            ))}
        </div>
        {showStudySidebarMobile && (
          <StudyBasketSectionJumps
            counts={sectionCounts}
            scrollRef={mobileDrawerScrollRef}
          />
        )}
        {showStudySidebarMobile && (
          <div
            ref={mobileDrawerScrollRef}
            onScroll={(event) => rememberScroll(event.currentTarget)}
            className="p-3 space-y-3 overflow-y-auto min-h-0 overscroll-y-contain pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)]"
          >
            <StudyBasketContent
              lastJumpPosition={lastJumpPosition}
              returnToLastJumpPosition={returnToLastJumpPosition}
              lookupItems={lookupItems}
              removeLookupItem={removeLookupItem}
              bookmarkedSentences={bookmarkedSentences}
              removeBookmarkedSentence={removeBookmarkedSentence}
              sortedUnclearMarks={sortedUnclearMarks}
              focusTranscriptRevealOnDemand={focusTranscriptRevealOnDemand}
              revealedUnclearKeys={revealedUnclearKeys}
              playUnclearMark={playUnclearMark}
              incrementUnclearMarkJump={incrementUnclearMarkJump}
              removeUnclearMark={removeUnclearMark}
              toggleRevealUnclearSentence={toggleRevealUnclearSentence}
              jumpToSentence={jumpToSentence}
              defaultUnclearMarkRewindSeconds={defaultUnclearMarkRewindSeconds}
              selectedStudyBasketItemKey={selectedStudyBasketItemKey}
              selectStudyBasketItem={resolvedSelectStudyBasketItem}
              expandedGroups={expandedGroups}
              setSectionExpanded={setSectionExpanded}
            />
          </div>
        )}
      </aside>
    </>
  );
}, areStudyBasketPanelPropsEqual);

StudyBasketContent.displayName = "StudyBasketContent";
StudyBasketPanel.displayName = "StudyBasketPanel";

interface QuickJumpOverlayProps {
  quickJumpActive: boolean;
  quickJumpBadges: QuickJumpBadge[];
  quickJumpInput: string;
  selectedWord: string | null;
}

export function QuickJumpOverlay({
  quickJumpActive,
  quickJumpBadges,
  quickJumpInput,
  selectedWord,
}: QuickJumpOverlayProps) {
  const { t } = useI18n();
  if (!quickJumpActive || quickJumpBadges.length === 0 || selectedWord) {
    return null;
  }

  const normalizedInput = quickJumpInput.trim().toLowerCase();

  return (
    <div className="fixed inset-0 z-40 pointer-events-none">
      {quickJumpBadges.map((badge) => {
        const matchesInput =
          !normalizedInput || badge.label.startsWith(normalizedInput);
        return (
          <div
            key={badge.id}
            data-quick-jump-badge={badge.id}
            className={`absolute inline-flex h-3.5 min-w-3.5 -translate-x-1/2 items-center justify-center rounded border px-0.5 text-[9px] leading-none font-mono tracking-normal shadow-sm transition-[opacity,transform] ${
              matchesInput ? "opacity-100" : "opacity-20 scale-95"
            } ${
              badge.isSelected
                ? "border-category-dictionary-border text-category-dictionary-fg bg-surface-card/70"
                : badge.isCollocation
                  ? "border-category-dictionary-border/70 text-category-dictionary-fg/90 bg-surface-raised/60"
                  : "border-border text-text-primary bg-surface-card/60"
            }`}
            style={{
              left: `${badge.centerX}px`,
              top: `${badge.y}px`,
              width: `${badge.width}px`,
            }}
          >
            {badge.label}
          </div>
        );
      })}
      <div className="absolute bottom-3 end-3 rounded-md border border-border bg-surface-card px-3 py-1 text-[11px] text-text-secondary font-mono shadow-soft">
        {t("player:quickJump.title")}{" "}
        {quickJumpInput
          ? t("player:quickJump.input", { input: quickJumpInput })
          : ""}{" "}
        · {t("player:quickJump.hint")}
      </div>
    </div>
  );
}

interface HotkeyHelpModalProps {
  studyActionsEnabled?: boolean;
  showHotkeyHelp: boolean;
  setShowHotkeyHelp: (next: boolean) => void;
  keymapMode: "vim" | "standard";
}

export function HotkeyHelpModal({
  studyActionsEnabled = true,
  showHotkeyHelp,
  setShowHotkeyHelp,
  keymapMode,
}: HotkeyHelpModalProps) {
  const { t } = useI18n();
  const handleClose = useCallback(
    () => setShowHotkeyHelp(false),
    [setShowHotkeyHelp],
  );
  const dialogRef = useModalFocus<HTMLDivElement>({
    open: showHotkeyHelp,
    onClose: handleClose,
  });

  if (!showHotkeyHelp) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-text-primary/20 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={handleClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="player-keyboard-help-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-xl border border-border bg-surface-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
          <h2
            id="player-keyboard-help-title"
            className="text-sm font-semibold text-text-primary"
          >
            {t("player:hotkeys.title")}
          </h2>
          <button
            type="button"
            aria-label={t("player:hotkeys.close")}
            onClick={handleClose}
            className="text-xs px-2 py-0.5 rounded border border-border text-text-secondary hover:text-text-primary"
          >
            {t("player:hotkeys.escapeKey")}
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs text-text-secondary">
          <div className="text-text-muted">
            {t("player:hotkeys.mode")}{" "}
            {t(
              keymapMode === "vim"
                ? "player:hotkeys.vim"
                : "player:hotkeys.standard",
            )}
          </div>
          <div className="grid grid-cols-[90px_1fr] gap-y-2 gap-x-3">
            <div className="text-text-muted">
              {t("player:hotkeys.playPause")}
            </div>
            <div className="font-mono">{t("player:hotkeys.space")}</div>
            <div className="text-text-muted">
              {t("player:hotkeys.prevNextSentence")}
            </div>
            <div className="font-mono">
              {keymapMode === "vim" ? "k / j" : "ArrowUp / ArrowDown"}
            </div>
            {studyActionsEnabled && (
              <>
                <div className="text-text-muted">
                  {t("player:hotkeys.prevNextBasket")}
                </div>
                <div className="font-mono">
                  {keymapMode === "vim"
                    ? "Shift+K / Shift+J"
                    : "Shift+ArrowUp / Shift+ArrowDown"}
                </div>
              </>
            )}
            <div className="text-text-muted">{t("player:hotkeys.seek")}</div>
            <div className="font-mono">{t("player:hotkeys.arrows")}</div>
            <div className="text-text-muted">
              {t("player:actions.backToPlaying")}
            </div>
            <div className="font-mono">F</div>
            <div className="text-text-muted">
              {t("player:hotkeys.loopSentence")}
            </div>
            <div className="font-mono">L</div>
            <div className="text-text-muted">
              {t("player:hotkeys.playbackSpeed")}
            </div>
            <div className="font-mono">- / +</div>
            {studyActionsEnabled && (
              <>
                <div className="text-text-muted">
                  {t("player:hotkeys.quickJump")}
                </div>
                <div className="font-mono">
                  {keymapMode === "vim" ? "s" : "Ctrl+Enter"}
                </div>
                <div className="text-text-muted">
                  {t("player:hotkeys.bookmark")}
                </div>
                <div className="font-mono">B</div>
                <div className="text-text-muted">
                  {t("player:hotkeys.clip")}
                </div>
                <div className="font-mono">C</div>
                <div className="text-text-muted">
                  {t("player:hotkeys.lookupSelected")}
                </div>
                <div className="font-mono">
                  {t("player:hotkeys.enterShiftK")}
                </div>
                <div className="text-text-muted">
                  {t("player:hotkeys.jumpCycle")}
                </div>
                <div className="font-mono">; / ,</div>
                <div className="text-text-muted">
                  {t("player:hotkeys.markUnclear")}
                </div>
                <div className="font-mono">M</div>
              </>
            )}
            <div className="text-text-muted">
              {t("player:hotkeys.closePanel")}
            </div>
            <div className="font-mono">{t("player:hotkeys.escape")}</div>
            <div className="text-text-muted">
              {t("player:hotkeys.subtitleOffset")}
            </div>
            <div className="font-mono">[ / ] / \\</div>
            <div className="text-text-muted">{t("player:hotkeys.help")}</div>
            <div className="font-mono">?</div>
          </div>
        </div>
      </div>
    </div>
  );
}
