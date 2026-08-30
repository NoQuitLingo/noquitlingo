import { memo, type ReactNode, useState } from "react";
import { Image } from "expo-image";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  Flag,
  Plus,
  Repeat,
  Scissors,
  Trash2,
} from "lucide-react-native";

import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens, rgbaToken } from "../../styles/tokens";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import { getMobileUnifiedFocusPanelPresentation } from "./mobileUnifiedPlayerLayout";
import {
  type BookmarkedSentence,
  type LookupItem,
  type SegmentItem,
  type StudyBasketItem,
  type UnifiedSourceType,
  type UnclearMark,
} from "./unifiedPlayerTypes";
import {
  clamp,
  DEFAULT_UNCLEAR_REWIND_SECONDS,
  renderHighlightedText,
} from "./unifiedPlayerUtils";

type SegmentReplayHandler = (
  segment: SegmentItem,
  targetId: string,
  offsetStart?: boolean,
) => Promise<void>;

type FocusSaveSentenceButtonProps = {
  canUseActions: boolean;
  sentenceSaved: boolean;
  onSaveSentence: () => void;
};

const transcriptRowStyles = StyleSheet.create({
  base: {
    borderLeftWidth: 4,
  },
  active: {
    backgroundColor: colorTokens.surface.card,
    borderLeftColor: colorTokens.action.primaryBg,
  },
  inactive: {
    backgroundColor: "transparent",
    borderLeftColor: "transparent",
    opacity: 0.72,
  },
  textWrap: {
    alignItems: "baseline",
    flexDirection: "row",
    flexWrap: "wrap",
  },
});

const focusPanelPresentation = getMobileUnifiedFocusPanelPresentation();

const focusPanelStyles = StyleSheet.create({
  artwork: {
    width: focusPanelPresentation.artworkSize,
    height: focusPanelPresentation.artworkSize,
    borderRadius: 24,
    backgroundColor: colorTokens.surface.raised,
  },
  content: {
    alignSelf: "center",
    maxWidth: 360,
    width: "100%",
  },
  statSurface: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.42),
    borderColor: colorTokens.border.subtle,
  },
  actionSurface: {
    backgroundColor: rgbaToken(colorTokens.surface.cardRgb, 0.24),
    borderColor: colorTokens.border.subtle,
  },
});

function formatStudyBasketTime(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }

  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function EmptyBasketSection({ children }: { children: string }) {
  return <Text className="text-text-muted text-xs">{children}</Text>;
}

export function FocusListeningPanel({
  artworkUrl,
  currentTimeLabel,
  activeSentenceLabel,
  unclearCount,
  replayLeadSeconds,
  replayCount,
  canUseActions,
  canClip,
  sentenceSaved,
  clipSaved,
  onMarkUnclear,
  onSaveSentence,
  onClip,
}: {
  artworkUrl?: string | null;
  currentTimeLabel: string;
  activeSentenceLabel: string;
  unclearCount: number;
  replayLeadSeconds: number;
  replayCount: number;
  canUseActions: boolean;
  canClip: boolean;
  sentenceSaved: boolean;
  clipSaved: boolean;
  onMarkUnclear: () => void;
  onSaveSentence: () => void;
  onClip: () => void;
}) {
  return (
    <View className="flex-1 px-5 py-2 justify-center">
      <View className="items-center" style={focusPanelStyles.content}>
        {artworkUrl ? (
          <Image
            source={{ uri: artworkUrl }}
            style={focusPanelStyles.artwork}
            contentFit="cover"
          />
        ) : (
          <View
            className="items-center justify-center border border-border-default"
            style={[
              focusPanelStyles.artwork,
              nativeWindFallbacks.borderDefault,
            ]}
          >
            <Text className="text-text-muted text-[10px] uppercase font-bold">
              Podcast
            </Text>
          </View>
        )}

        <Text className="mt-4 text-action-primary-bg text-[10px] uppercase font-bold tracking-widest text-center">
          Focus Listening
        </Text>
        <Text className="mt-2 text-text-primary text-2xl font-bold text-center">
          Listen first, read later
        </Text>
        <Text className="mt-2 text-text-muted text-sm leading-5 text-center">
          Transcript is intentionally hidden to keep your ear in charge.
        </Text>

        <View className="mt-5 flex-row gap-2 self-stretch">
          <FocusStat label="Time" value={currentTimeLabel} />
          <FocusStat label="Sentence" value={activeSentenceLabel} />
          <FocusStat label="Unclear" value={String(unclearCount)} />
        </View>

        <Text className="mt-5 self-start text-text-muted text-[10px] uppercase font-bold tracking-wider">
          Quick Action
        </Text>
        <View className="mt-3 flex-row gap-2 self-stretch">
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Mark current sentence unclear"
            disabled={!canUseActions}
            onPress={onMarkUnclear}
            className="flex-1 h-11 rounded-full border items-center justify-center"
            style={[
              focusPanelStyles.actionSurface,
              !canUseActions ? { opacity: 0.45 } : null,
            ]}
          >
            <Flag size={18} color={colorTokens.text.secondary} />
          </TouchableOpacity>
          <TouchableOpacity
            testID="focus-clip-button"
            accessibilityRole="button"
            accessibilityLabel={
              clipSaved ? "Remove current Clip" : "Clip current moment"
            }
            accessibilityState={{ selected: clipSaved }}
            disabled={!canClip}
            onPress={onClip}
            className="flex-1 h-11 rounded-full border items-center justify-center"
            style={[
              focusPanelStyles.actionSurface,
              clipSaved ? nativeWindFallbacks.primarySoft : null,
              !canClip ? { opacity: 0.45 } : null,
            ]}
          >
            <Scissors
              size={18}
              color={
                clipSaved
                  ? colorTokens.action.primaryBg
                  : colorTokens.text.secondary
              }
            />
          </TouchableOpacity>
          <FocusSaveSentenceButton
            canUseActions={canUseActions}
            sentenceSaved={sentenceSaved}
            onSaveSentence={onSaveSentence}
          />
        </View>
        <Text className="mt-3 text-text-muted text-[11px] leading-4 text-center">
          Flag replays x{Math.max(1, replayCount)} from {replayLeadSeconds}s
          earlier. Scissors saves a Clip. Bookmark keeps the sentence.
        </Text>
      </View>
    </View>
  );
}

export const FocusSaveSentenceButton = memo(function FocusSaveSentenceButton({
  canUseActions,
  sentenceSaved,
  onSaveSentence,
}: FocusSaveSentenceButtonProps) {
  return (
    <TouchableOpacity
      testID="focus-save-sentence-button"
      accessibilityRole="button"
      accessibilityLabel={
        sentenceSaved ? "Remove sentence bookmark" : "Bookmark current sentence"
      }
      accessibilityState={{ selected: sentenceSaved }}
      disabled={!canUseActions}
      onPress={onSaveSentence}
      className="flex-1 h-11 rounded-full border items-center justify-center"
      style={[
        focusPanelStyles.actionSurface,
        !canUseActions ? { opacity: 0.45 } : null,
      ]}
    >
      <Bookmark
        size={18}
        color={colorTokens.text.secondary}
        fill={sentenceSaved ? colorTokens.text.secondary : "none"}
      />
    </TouchableOpacity>
  );
});

function FocusStat({ label, value }: { label: string; value: string }) {
  return (
    <View
      className="flex-1 rounded-lg border px-3 py-2"
      style={focusPanelStyles.statSurface}
    >
      <Text className="text-text-muted text-[9px] uppercase font-bold">
        {label}
      </Text>
      <Text className="mt-1 text-text-primary text-sm font-mono">{value}</Text>
    </View>
  );
}

export function StudyBasketDrawerContent({
  lookupItems,
  bookmarkedSentences,
  unclearMarks,
  onFocusLookup,
  onRemoveLookup,
  onFocusBookmark,
  onRemoveBookmark,
  onPlayUnclearMark,
  onRemoveUnclearMark,
}: {
  lookupItems: LookupItem[];
  bookmarkedSentences: BookmarkedSentence[];
  unclearMarks: UnclearMark[];
  onFocusLookup: (item: LookupItem) => void;
  onRemoveLookup: (key: string) => void;
  onFocusBookmark: (item: BookmarkedSentence) => void;
  onRemoveBookmark: (id: string) => void;
  onPlayUnclearMark: (mark: UnclearMark) => void;
  onRemoveUnclearMark: (id: string) => void;
}) {
  const [lookupsExpanded, setLookupsExpanded] = useState(true);
  const [savedSentencesExpanded, setSavedSentencesExpanded] = useState(true);
  const [unclearMarksExpanded, setUnclearMarksExpanded] = useState(true);

  return (
    <View className="gap-4">
      <Text className="text-text-muted text-xs leading-5">
        Collect lookup history, saved lines, and unclear marks while you study.
      </Text>

      <View>
        <TouchableOpacity
          accessibilityLabel={`${lookupsExpanded ? "Collapse" : "Expand"} Lookups`}
          accessibilityRole="button"
          accessibilityState={{ expanded: lookupsExpanded }}
          onPress={() => setLookupsExpanded((expanded) => !expanded)}
          className="mb-2 flex-row items-center justify-between gap-2"
        >
          <Text className="text-text-muted text-[11px] uppercase tracking-wider">
            Lookups ({lookupItems.length})
          </Text>
          {lookupsExpanded ? (
            <ChevronDown size={15} color={colorTokens.text.muted} />
          ) : (
            <ChevronRight size={15} color={colorTokens.text.muted} />
          )}
        </TouchableOpacity>
        {lookupsExpanded ? (
          <View>
            {lookupItems.length === 0 ? (
              <EmptyBasketSection>
                Click words/collocations in active subtitle lines.
              </EmptyBasketSection>
            ) : null}
            {lookupItems.map((item) => (
              <View
                key={item.key}
                className="mb-2 rounded-lg border border-border-default bg-surface-card p-2"
                style={nativeWindFallbacks.borderDefault}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-1 min-w-0">
                    <Text
                      className="text-text-primary text-sm font-medium"
                      numberOfLines={1}
                    >
                      {item.text}
                      {item.count > 1 ? ` x${item.count}` : ""}
                    </Text>
                    <Text
                      className="text-text-muted text-[10px] mt-1"
                      numberOfLines={2}
                    >
                      {item.sentence || "(No context sentence)"}
                    </Text>
                  </View>
                  <TouchableOpacity
                    className="h-8 px-2 rounded border border-border-default bg-surface-raised items-center justify-center"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => onRemoveLookup(item.key)}
                  >
                    <Trash2 size={12} color={colorTokens.text.muted} />
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  className="mt-2 self-start px-2 py-1 rounded border border-border-default bg-surface-raised"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => onFocusLookup(item)}
                >
                  <Text className="text-text-secondary text-[11px] font-bold uppercase">
                    Focus
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      <View>
        <TouchableOpacity
          accessibilityLabel={`${savedSentencesExpanded ? "Collapse" : "Expand"} Saved Sentences`}
          accessibilityRole="button"
          accessibilityState={{ expanded: savedSentencesExpanded }}
          onPress={() => setSavedSentencesExpanded((expanded) => !expanded)}
          className="mb-2 flex-row items-center justify-between gap-2"
        >
          <Text className="text-text-muted text-[11px] uppercase tracking-wider">
            Saved Sentences ({bookmarkedSentences.length})
          </Text>
          {savedSentencesExpanded ? (
            <ChevronDown size={15} color={colorTokens.text.muted} />
          ) : (
            <ChevronRight size={15} color={colorTokens.text.muted} />
          )}
        </TouchableOpacity>
        {savedSentencesExpanded ? (
          <View>
            {bookmarkedSentences.length === 0 ? (
              <EmptyBasketSection>
                Bookmark useful subtitle sentences first.
              </EmptyBasketSection>
            ) : null}
            {bookmarkedSentences.map((item) => (
              <View
                key={item.id}
                className="mb-2 rounded-lg border border-border-default bg-surface-card p-2"
                style={nativeWindFallbacks.borderDefault}
              >
                <View className="flex-row items-start justify-between gap-2">
                  <Text className="flex-1 text-text-secondary text-sm leading-5">
                    {item.text}
                  </Text>
                  <TouchableOpacity
                    className="h-8 px-2 rounded border border-border-default bg-surface-raised items-center justify-center"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => onRemoveBookmark(item.id)}
                  >
                    <Trash2 size={12} color={colorTokens.text.muted} />
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  className="mt-2 self-start px-2 py-1 rounded border border-border-default bg-surface-raised"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => onFocusBookmark(item)}
                >
                  <Text className="text-text-secondary text-[11px] font-bold uppercase">
                    Focus
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      <View>
        <TouchableOpacity
          accessibilityLabel={`${unclearMarksExpanded ? "Collapse" : "Expand"} Unclear Marks`}
          accessibilityRole="button"
          accessibilityState={{ expanded: unclearMarksExpanded }}
          onPress={() => setUnclearMarksExpanded((expanded) => !expanded)}
          className="mb-2 flex-row items-center justify-between gap-2"
        >
          <Text className="text-text-muted text-[11px] uppercase tracking-wider">
            Unclear Marks ({unclearMarks.length})
          </Text>
          {unclearMarksExpanded ? (
            <ChevronDown size={15} color={colorTokens.text.muted} />
          ) : (
            <ChevronRight size={15} color={colorTokens.text.muted} />
          )}
        </TouchableOpacity>
        {unclearMarksExpanded ? (
          <View>
            {unclearMarks.length === 0 ? (
              <EmptyBasketSection>
                Mark unclear moments in Focus mode first.
              </EmptyBasketSection>
            ) : null}
            {unclearMarks.map((mark) => (
              <View
                key={mark.id}
                className="mb-2 rounded-lg border border-border-default bg-surface-card p-2"
                style={nativeWindFallbacks.borderDefault}
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-text-muted text-[11px] font-mono">
                    {formatStudyBasketTime(mark.markTime)}
                  </Text>
                  <TouchableOpacity
                    className="h-8 px-2 rounded border border-border-default bg-surface-raised items-center justify-center"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => onRemoveUnclearMark(mark.id)}
                  >
                    <Trash2 size={12} color={colorTokens.text.muted} />
                  </TouchableOpacity>
                </View>
                <Text className="mt-1 text-text-secondary text-sm leading-5">
                  {mark.text || "(No transcript text)"}
                </Text>
                <TouchableOpacity
                  className="mt-2 self-start px-2 py-1 rounded border border-border-default bg-surface-raised"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => onPlayUnclearMark(mark)}
                >
                  <Text className="text-text-secondary text-[11px] font-bold uppercase">
                    Play
                  </Text>
                </TouchableOpacity>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function FocusUnclearPanel({
  unclearMarkAutoReplayCount,
  focusListeningQuickMarkEnabled,
  normalizedSourceType,
  unclearMarks,
  enqueuePodcastReviewPending,
  onEnqueuePodcastReview,
  onMarkUnclear,
  onFocusReplay,
  onReplayNextUnclear,
  onSetUnclearMarkAutoReplayCount,
  onClearUnclearMarks,
  findSegmentForMark,
  onMissingSegment,
  startSegmentReplay,
  removeUnclearMark,
}: {
  unclearMarkAutoReplayCount: number;
  focusListeningQuickMarkEnabled: boolean;
  normalizedSourceType: UnifiedSourceType;
  unclearMarks: UnclearMark[];
  enqueuePodcastReviewPending: boolean;
  onEnqueuePodcastReview: () => void;
  onMarkUnclear: () => void;
  onFocusReplay: () => Promise<void>;
  onReplayNextUnclear: () => Promise<void>;
  onSetUnclearMarkAutoReplayCount: (value: number) => void;
  onClearUnclearMarks: () => void;
  findSegmentForMark: (mark: UnclearMark) => SegmentItem | null;
  onMissingSegment?: (startAt?: number) => void;
  startSegmentReplay: SegmentReplayHandler;
  removeUnclearMark: (markId: string) => void;
}) {
  return (
    <View
      className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">Focus + Unclear</Text>
        <View className="items-end">
          <Text className="text-text-muted text-xs">
            Replay x{Math.max(0, unclearMarkAutoReplayCount)}
          </Text>
          <Text className="text-text-muted text-[10px] uppercase">
            Quick mark {focusListeningQuickMarkEnabled ? "on" : "off"}
          </Text>
        </View>
      </View>
      <View className="flex-row flex-wrap gap-2 mb-3">
        {focusListeningQuickMarkEnabled ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-status-warning-fg/10 border border-status-warning-fg/30"
            style={nativeWindFallbacks.warningSoft}
            onPress={onMarkUnclear}
          >
            <Text className="text-status-warning-fg text-xs font-bold uppercase">
              Mark Unclear
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-action-info-bg/10 border border-action-info-bg/30"
          style={nativeWindFallbacks.infoSoft}
          onPress={() => void onFocusReplay()}
        >
          <View className="flex-row items-center">
            <Repeat size={12} color={colorTokens.status.info} />
            <Text className="text-action-info-bg text-xs font-bold uppercase ml-1">
              Focus Replay
            </Text>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-surface-raised border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => void onReplayNextUnclear()}
        >
          <Text className="text-text-secondary text-xs font-bold uppercase">
            Replay Next
          </Text>
        </TouchableOpacity>
        {normalizedSourceType === "podcast" && unclearMarks.length > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-action-primary-bg/10 border border-action-primary-bg/30"
            style={nativeWindFallbacks.primarySoft}
            disabled={enqueuePodcastReviewPending}
            onPress={onEnqueuePodcastReview}
          >
            <Text className="text-action-primary-bg text-xs font-bold uppercase">
              Add To Podcast Review
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {!focusListeningQuickMarkEnabled ? (
        <Text className="text-text-muted text-xs mb-3">
          Quick mark is disabled in Settings. Replay controls remain available.
        </Text>
      ) : null}

      <View className="flex-row items-center gap-2">
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-surface-raised border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={() =>
            onSetUnclearMarkAutoReplayCount(
              clamp(unclearMarkAutoReplayCount - 1, 0, 5),
            )
          }
        >
          <Text className="text-text-secondary text-xs font-bold uppercase">
            Replay -1
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-surface-raised border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={() =>
            onSetUnclearMarkAutoReplayCount(
              clamp(unclearMarkAutoReplayCount + 1, 0, 5),
            )
          }
        >
          <Text className="text-text-secondary text-xs font-bold uppercase">
            Replay +1
          </Text>
        </TouchableOpacity>
      </View>

      {unclearMarks.length > 0 ? (
        <View
          className="mt-3 border-t border-border-default pt-3"
          style={nativeWindFallbacks.borderTopDefault}
        >
          <View className="flex-row items-center justify-between mb-2">
            <Text className="text-text-muted text-[10px] uppercase font-bold">
              Queue persists for this content
            </Text>
            <TouchableOpacity
              className="px-2 py-1 rounded border border-border-default bg-surface-raised"
              style={nativeWindFallbacks.borderDefault}
              onPress={onClearUnclearMarks}
            >
              <Text className="text-text-secondary text-[10px] uppercase font-bold">
                Clear
              </Text>
            </TouchableOpacity>
          </View>
          {unclearMarks.map((mark) => (
            <View
              key={mark.id}
              className="mb-2 bg-surface-raised border border-border-default rounded-lg p-2.5"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] mb-0.5">
                {Math.floor(mark.markTime)}s
              </Text>
              <Text className="text-text-secondary text-xs" numberOfLines={2}>
                {mark.text}
              </Text>
              <View className="flex-row flex-wrap gap-2 mt-2">
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-action-info-bg/10 border border-action-info-bg/30"
                  style={nativeWindFallbacks.infoSoft}
                  onPress={async () => {
                    const target = findSegmentForMark(mark);
                    if (!target) {
                      onMissingSegment?.(
                        Math.max(
                          0,
                          mark.markTime - DEFAULT_UNCLEAR_REWIND_SECONDS,
                        ),
                      );
                      return;
                    }
                    await startSegmentReplay(target, target.id);
                  }}
                >
                  <Text className="text-action-info-bg text-[10px] font-bold uppercase">
                    Replay
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-surface-canvas border border-border-default"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() => removeUnclearMark(mark.id)}
                >
                  <Text className="text-text-secondary text-[10px] font-bold uppercase">
                    Remove
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function CollectedSentenceCard({
  item,
  activeWordbookSet,
  addToReviewPending,
  onAddToReview,
  onFocus,
  onRemove,
}: {
  item: StudyBasketItem | BookmarkedSentence;
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  onAddToReview: () => void;
  onFocus?: () => void;
  onRemove: () => void;
}) {
  return (
    <View
      className="mb-2 bg-surface-raised border border-border-default rounded-lg p-2.5"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-muted text-[10px] mb-1">
        {Math.floor(item.startTime)}s - {Math.floor(item.endTime)}s
      </Text>
      <Text className="text-text-secondary text-xs mb-2" numberOfLines={2}>
        {renderHighlightedText(
          item.text,
          extractCustomWordbookHighlights(item.text, activeWordbookSet),
        )}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded bg-action-info-bg/10 border border-action-info-bg/30"
          style={nativeWindFallbacks.infoSoft}
          disabled={addToReviewPending}
          onPress={onAddToReview}
        >
          <Text className="text-action-info-bg text-[10px] font-bold uppercase">
            Add to Review
          </Text>
        </TouchableOpacity>
        {onFocus ? (
          <TouchableOpacity
            className="px-2.5 py-1.5 rounded bg-action-primary-bg/10 border border-action-primary-bg/30"
            style={nativeWindFallbacks.primarySoft}
            onPress={onFocus}
          >
            <Text className="text-action-primary-bg text-[10px] font-bold uppercase">
              Focus
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded bg-surface-canvas border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={onRemove}
        >
          <View className="flex-row items-center">
            <Trash2 size={11} color={colorTokens.text.muted} />
            <Text className="text-text-secondary text-[10px] font-bold uppercase ml-1">
              Remove
            </Text>
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export function StudyBasketPanel({
  studyBasket,
  bookmarkedSentencesCount,
  selectedSegmentBookmarked,
  activeWordbookSet,
  addToReviewPending,
  addCollectedToReviewPending,
  onAddSelectionToBasket,
  onToggleSelectedBookmark,
  onAddCollectedToReview,
  onAddItemToReview,
  onFocusItem,
  onClearStudyBasket,
  onRemoveStudyBasketItem,
}: {
  studyBasket: StudyBasketItem[];
  bookmarkedSentencesCount: number;
  selectedSegmentBookmarked: boolean;
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  addCollectedToReviewPending: boolean;
  onAddSelectionToBasket: () => void;
  onToggleSelectedBookmark: () => void;
  onAddCollectedToReview: () => void;
  onAddItemToReview: (item: StudyBasketItem) => void;
  onFocusItem?: (item: StudyBasketItem) => void;
  onClearStudyBasket: () => void;
  onRemoveStudyBasketItem: (id: string) => void;
}) {
  return (
    <View
      className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">Basket</Text>
        <Text className="text-text-muted text-xs">
          {studyBasket.length} items
        </Text>
      </View>
      <View className="flex-row flex-wrap gap-2 mb-3">
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-action-primary-bg/10 border border-action-primary-bg/30"
          style={nativeWindFallbacks.primarySoft}
          onPress={onAddSelectionToBasket}
        >
          <View className="flex-row items-center">
            <Plus size={12} color={colorTokens.text.primary} />
            <Text className="text-action-primary-bg text-xs font-bold uppercase ml-1">
              Add Selection
            </Text>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          className={`px-3 py-2 rounded-lg border ${
            selectedSegmentBookmarked
              ? "bg-action-info-bg/10 border-action-info-bg/30"
              : "bg-surface-raised border-border-default"
          }`}
          style={
            selectedSegmentBookmarked
              ? nativeWindFallbacks.infoSoft
              : nativeWindFallbacks.borderDefault
          }
          onPress={onToggleSelectedBookmark}
        >
          <View className="flex-row items-center">
            <Bookmark
              size={12}
              color={
                selectedSegmentBookmarked
                  ? colorTokens.status.info
                  : colorTokens.text.secondary
              }
            />
            <Text
              className={`text-xs font-bold uppercase ml-1 ${
                selectedSegmentBookmarked
                  ? "text-action-info-bg"
                  : "text-text-secondary"
              }`}
            >
              {selectedSegmentBookmarked ? "Saved" : "Save Sentence"}
            </Text>
          </View>
        </TouchableOpacity>
        {studyBasket.length > 0 || bookmarkedSentencesCount > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-action-info-bg/10 border border-action-info-bg/30"
            style={nativeWindFallbacks.infoSoft}
            disabled={addCollectedToReviewPending}
            onPress={onAddCollectedToReview}
          >
            <Text className="text-action-info-bg text-xs font-bold uppercase">
              Add All To Review
            </Text>
          </TouchableOpacity>
        ) : null}
        {studyBasket.length > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-surface-raised border border-border-default"
            style={nativeWindFallbacks.borderDefault}
            onPress={onClearStudyBasket}
          >
            <Text className="text-text-secondary text-xs font-bold uppercase">
              Clear Basket
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {studyBasket.map((item) => (
        <CollectedSentenceCard
          key={item.id}
          item={item}
          activeWordbookSet={activeWordbookSet}
          addToReviewPending={addToReviewPending}
          onAddToReview={() => onAddItemToReview(item)}
          onFocus={onFocusItem ? () => onFocusItem(item) : undefined}
          onRemove={() => onRemoveStudyBasketItem(item.id)}
        />
      ))}
    </View>
  );
}

export function SavedSentencesPanel({
  bookmarkedSentences,
  activeWordbookSet,
  addToReviewPending,
  onAddItemToReview,
  onFocusItem,
  onRemoveBookmark,
}: {
  bookmarkedSentences: BookmarkedSentence[];
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  onAddItemToReview: (item: BookmarkedSentence) => void;
  onFocusItem?: (item: BookmarkedSentence) => void;
  onRemoveBookmark: (id: string) => void;
}) {
  return (
    <View
      className="bg-surface-card border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">Saved Sentences</Text>
        <Text className="text-text-muted text-xs">
          {bookmarkedSentences.length} items
        </Text>
      </View>
      <Text className="text-text-muted text-xs mb-3">
        Keep important transcript lines for later review.
      </Text>
      {bookmarkedSentences.length === 0 ? (
        <Text className="text-text-muted text-sm">
          Save a selected sentence to keep it across re-entry.
        </Text>
      ) : null}
      {bookmarkedSentences.map((item) => (
        <CollectedSentenceCard
          key={item.id}
          item={item}
          activeWordbookSet={activeWordbookSet}
          addToReviewPending={addToReviewPending}
          onAddToReview={() => onAddItemToReview(item)}
          onFocus={onFocusItem ? () => onFocusItem(item) : undefined}
          onRemove={() => onRemoveBookmark(item.id)}
        />
      ))}
    </View>
  );
}

export const UnifiedPlayerSegmentRow = memo(function UnifiedPlayerSegmentRow({
  segment,
  selected,
  playbackActive,
  collocationPreviewActive,
  isBookmarked,
  isClipped,
  wordbookHighlights,
  focusListeningTranscriptRevealOnDemand,
  onPress,
  onToggleBookmark,
  onToggleClip,
  renderText,
}: {
  segment: SegmentItem;
  selected: boolean;
  playbackActive?: boolean;
  collocationPreviewActive?: boolean;
  isBookmarked?: boolean;
  isClipped?: boolean;
  wordbookHighlights: Set<string>;
  focusListeningTranscriptRevealOnDemand: boolean;
  onPress: (segment: SegmentItem) => void;
  onToggleBookmark?: (segment: SegmentItem) => void;
  onToggleClip?: (segment: SegmentItem) => void;
  renderText?: (
    segment: SegmentItem,
    selected: boolean,
    index: number,
    state: { playbackActive: boolean; collocationPreviewActive: boolean },
  ) => ReactNode;
}) {
  return (
    <TouchableOpacity
      className="mb-1.5 px-3 py-2.5 rounded-lg"
      style={[
        transcriptRowStyles.base,
        selected ? transcriptRowStyles.active : transcriptRowStyles.inactive,
      ]}
      onPress={() => onPress(segment)}
      activeOpacity={0.82}
    >
      <View className="flex-row items-center justify-between gap-2 mb-0.5">
        <View className="flex-row items-center gap-2">
          <Text
            className={`text-xs font-mono ${
              selected ? "text-action-primary-bg font-bold" : "text-text-muted"
            }`}
          >
            {Math.floor(segment.startTime)}s
          </Text>
          {selected ? (
            <View className="h-1.5 w-1.5 rounded-full bg-action-primary-bg" />
          ) : null}
        </View>
        <View className="flex-row items-center gap-2">
          {selected ? (
            <Text className="text-text-muted text-[10px] font-mono">
              {Math.floor(segment.endTime)}s
            </Text>
          ) : null}
          {selected && onToggleClip ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                isClipped ? "Remove Clip" : "Clip current moment"
              }
              accessibilityState={{ selected: isClipped }}
              className="h-7 w-7 rounded-md border bg-surface-card border-border-default items-center justify-center"
              style={
                isClipped
                  ? nativeWindFallbacks.primarySoft
                  : nativeWindFallbacks.borderDefault
              }
              onPress={(event) => {
                event.stopPropagation();
                onToggleClip(segment);
              }}
            >
              <Scissors
                size={13}
                color={
                  isClipped
                    ? colorTokens.action.primaryBg
                    : colorTokens.text.muted
                }
              />
            </TouchableOpacity>
          ) : null}
          {onToggleBookmark ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                isBookmarked ? "Remove saved sentence" : "Save sentence"
              }
              className="h-7 w-7 rounded-md border bg-surface-card border-border-default items-center justify-center"
              style={
                isBookmarked
                  ? nativeWindFallbacks.primarySoft
                  : nativeWindFallbacks.borderDefault
              }
              onPress={(event) => {
                event.stopPropagation();
                onToggleBookmark(segment);
              }}
            >
              <Bookmark
                size={13}
                color={
                  isBookmarked
                    ? colorTokens.text.primary
                    : colorTokens.text.muted
                }
                fill={isBookmarked ? colorTokens.text.primary : "none"}
              />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
      {focusListeningTranscriptRevealOnDemand && !selected ? (
        <Text className="text-text-muted text-sm italic">
          Hidden until selected
        </Text>
      ) : (
        <View style={transcriptRowStyles.textWrap}>
          {renderText ? (
            renderText(segment, selected, segment.segmentIndex, {
              playbackActive: Boolean(playbackActive),
              collocationPreviewActive: Boolean(collocationPreviewActive),
            })
          ) : (
            <Text
              className={`text-base leading-6 ${
                selected ? "text-text-primary" : "text-text-secondary"
              }`}
            >
              {renderHighlightedText(segment.text, wordbookHighlights)}
            </Text>
          )}
        </View>
      )}
    </TouchableOpacity>
  );
}, areUnifiedPlayerSegmentRowPropsEqual);

function areUnifiedPlayerSegmentRowPropsEqual(
  prev: {
    segment: SegmentItem;
    selected: boolean;
    playbackActive?: boolean;
    collocationPreviewActive?: boolean;
    isBookmarked?: boolean;
    isClipped?: boolean;
    wordbookHighlights: Set<string>;
    focusListeningTranscriptRevealOnDemand: boolean;
    onPress: (segment: SegmentItem) => void;
    onToggleBookmark?: (segment: SegmentItem) => void;
    onToggleClip?: (segment: SegmentItem) => void;
    renderText?: (
      segment: SegmentItem,
      selected: boolean,
      index: number,
      state: { playbackActive: boolean; collocationPreviewActive: boolean },
    ) => ReactNode;
  },
  next: {
    segment: SegmentItem;
    selected: boolean;
    playbackActive?: boolean;
    collocationPreviewActive?: boolean;
    isBookmarked?: boolean;
    isClipped?: boolean;
    wordbookHighlights: Set<string>;
    focusListeningTranscriptRevealOnDemand: boolean;
    onPress: (segment: SegmentItem) => void;
    onToggleBookmark?: (segment: SegmentItem) => void;
    onToggleClip?: (segment: SegmentItem) => void;
    renderText?: (
      segment: SegmentItem,
      selected: boolean,
      index: number,
      state: { playbackActive: boolean; collocationPreviewActive: boolean },
    ) => ReactNode;
  },
) {
  return (
    prev.segment === next.segment &&
    prev.selected === next.selected &&
    prev.playbackActive === next.playbackActive &&
    prev.collocationPreviewActive === next.collocationPreviewActive &&
    prev.isBookmarked === next.isBookmarked &&
    prev.isClipped === next.isClipped &&
    prev.wordbookHighlights === next.wordbookHighlights &&
    prev.focusListeningTranscriptRevealOnDemand ===
      next.focusListeningTranscriptRevealOnDemand &&
    prev.onPress === next.onPress &&
    prev.onToggleBookmark === next.onToggleBookmark &&
    prev.onToggleClip === next.onToggleClip &&
    prev.renderText === next.renderText
  );
}
