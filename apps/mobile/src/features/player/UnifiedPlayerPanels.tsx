import { Text, TouchableOpacity, View } from "react-native";
import { Bookmark, Plus, Repeat, Trash2 } from "lucide-react-native";

import CollocationLevelSwitch, {
  type CollocationDisplayLevel,
} from "../../components/content/CollocationLevelSwitch";
import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { extractCustomWordbookHighlights } from "../../utils/customWordbook";
import {
  type BookmarkedSentence,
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
  openNativePlayer,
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
  openNativePlayer: (startAt?: number) => void;
  startSegmentReplay: SegmentReplayHandler;
  removeUnclearMark: (markId: string) => void;
}) {
  return (
    <View
      className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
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
            className="px-3 py-2 rounded-lg bg-accent-warning/10 border border-accent-warning/30"
            style={nativeWindFallbacks.warningSoft}
            onPress={onMarkUnclear}
          >
            <Text className="text-accent-warning text-xs font-bold uppercase">
              Mark Unclear
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-accent-info/10 border border-accent-info/30"
          style={nativeWindFallbacks.infoSoft}
          onPress={() => void onFocusReplay()}
        >
          <View className="flex-row items-center">
            <Repeat size={12} color="#3B82F6" />
            <Text className="text-accent-info text-xs font-bold uppercase ml-1">
              Focus Replay
            </Text>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={() => void onReplayNextUnclear()}
        >
          <Text className="text-text-secondary text-xs font-bold uppercase">
            Replay Next
          </Text>
        </TouchableOpacity>
        {normalizedSourceType === "podcast" && unclearMarks.length > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-accent-primary/10 border border-accent-primary/30"
            style={nativeWindFallbacks.primarySoft}
            disabled={enqueuePodcastReviewPending}
            onPress={onEnqueuePodcastReview}
          >
            <Text className="text-accent-primary text-xs font-bold uppercase">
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
          className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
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
          className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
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
              className="px-2 py-1 rounded border border-border-default bg-bg-elevated"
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
              className="mb-2 bg-bg-elevated border border-border-default rounded-lg p-2.5"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-muted text-[10px] mb-0.5">
                {Math.floor(mark.markTime)}s
              </Text>
              <Text
                className="text-text-secondary text-xs"
                numberOfLines={2}
              >
                {mark.text}
              </Text>
              <View className="flex-row flex-wrap gap-2 mt-2">
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-accent-info/10 border border-accent-info/30"
                  style={nativeWindFallbacks.infoSoft}
                  onPress={async () => {
                    const target = findSegmentForMark(mark);
                    if (!target) {
                      openNativePlayer(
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
                  <Text className="text-accent-info text-[10px] font-bold uppercase">
                    Replay
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  className="px-2.5 py-1.5 rounded bg-bg-base border border-border-default"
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

export function CollocationPanel({
  collocationDisplayLevel,
  onChange,
}: {
  collocationDisplayLevel: CollocationDisplayLevel;
  onChange: (value: CollocationDisplayLevel) => void;
}) {
  return (
    <View
      className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">Collocations</Text>
        <Text className="text-text-muted text-xs uppercase">
          {collocationDisplayLevel}
        </Text>
      </View>
      <CollocationLevelSwitch
        value={collocationDisplayLevel}
        onChange={onChange}
      />
      <Text className="text-text-muted text-xs mt-3">
        Applies level filtering to transcript collocation signals.
      </Text>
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
  onFocus: () => void;
  onRemove: () => void;
}) {
  return (
    <View
      className="mb-2 bg-bg-elevated border border-border-default rounded-lg p-2.5"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-muted text-[10px] mb-1">
        {Math.floor(item.startTime)}s - {Math.floor(item.endTime)}s
      </Text>
      <Text
        className="text-text-secondary text-xs mb-2"
        numberOfLines={2}
      >
        {renderHighlightedText(
          item.text,
          extractCustomWordbookHighlights(item.text, activeWordbookSet),
        )}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded bg-accent-info/10 border border-accent-info/30"
          style={nativeWindFallbacks.infoSoft}
          disabled={addToReviewPending}
          onPress={onAddToReview}
        >
          <Text className="text-accent-info text-[10px] font-bold uppercase">
            Add to Review
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded bg-accent-primary/10 border border-accent-primary/30"
          style={nativeWindFallbacks.primarySoft}
          onPress={onFocus}
        >
          <Text className="text-accent-primary text-[10px] font-bold uppercase">
            Focus
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="px-2.5 py-1.5 rounded bg-bg-base border border-border-default"
          style={nativeWindFallbacks.borderDefault}
          onPress={onRemove}
        >
          <View className="flex-row items-center">
            <Trash2 size={11} color="#B8B8B8" />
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
  openNativePlayer,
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
  openNativePlayer: (startAt?: number) => void;
  onClearStudyBasket: () => void;
  onRemoveStudyBasketItem: (id: string) => void;
}) {
  return (
    <View
      className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">Study Basket</Text>
        <Text className="text-text-muted text-xs">{studyBasket.length} items</Text>
      </View>
      <View className="flex-row flex-wrap gap-2 mb-3">
        <TouchableOpacity
          className="px-3 py-2 rounded-lg bg-accent-primary/10 border border-accent-primary/30"
          style={nativeWindFallbacks.primarySoft}
          onPress={onAddSelectionToBasket}
        >
          <View className="flex-row items-center">
            <Plus size={12} color="#1b1f24" />
            <Text className="text-accent-primary text-xs font-bold uppercase ml-1">
              Add Selection
            </Text>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          className={`px-3 py-2 rounded-lg border ${
            selectedSegmentBookmarked
              ? "bg-accent-info/10 border-accent-info/30"
              : "bg-bg-elevated border-border-default"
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
              color={selectedSegmentBookmarked ? "#3B82F6" : "#4b5563"}
            />
            <Text
              className={`text-xs font-bold uppercase ml-1 ${
                selectedSegmentBookmarked
                  ? "text-accent-info"
                  : "text-text-secondary"
              }`}
            >
              {selectedSegmentBookmarked ? "Saved" : "Save Sentence"}
            </Text>
          </View>
        </TouchableOpacity>
        {studyBasket.length > 0 || bookmarkedSentencesCount > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-accent-info/10 border border-accent-info/30"
            style={nativeWindFallbacks.infoSoft}
            disabled={addCollectedToReviewPending}
            onPress={onAddCollectedToReview}
          >
            <Text className="text-accent-info text-xs font-bold uppercase">
              Add All To Review
            </Text>
          </TouchableOpacity>
        ) : null}
        {studyBasket.length > 0 ? (
          <TouchableOpacity
            className="px-3 py-2 rounded-lg bg-bg-elevated border border-border-default"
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
          onFocus={() => openNativePlayer(item.startTime)}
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
  openNativePlayer,
  onRemoveBookmark,
}: {
  bookmarkedSentences: BookmarkedSentence[];
  activeWordbookSet: Set<string>;
  addToReviewPending: boolean;
  onAddItemToReview: (item: BookmarkedSentence) => void;
  openNativePlayer: (startAt?: number) => void;
  onRemoveBookmark: (id: string) => void;
}) {
  return (
    <View
      className="bg-bg-surface border border-border-default rounded-xl p-4 mb-4"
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
          onFocus={() => openNativePlayer(item.startTime)}
          onRemove={() => onRemoveBookmark(item.id)}
        />
      ))}
    </View>
  );
}

export function TranscriptIntroPanel({
  activeWordbookWordsCount,
  focusListeningTranscriptRevealOnDemand,
}: {
  activeWordbookWordsCount: number;
  focusListeningTranscriptRevealOnDemand: boolean;
}) {
  return (
    <View
      className="bg-bg-surface border border-border-default rounded-xl p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row items-center justify-between mb-2">
        <Text className="text-text-primary font-semibold">
          Transcript Segments
        </Text>
        <Text className="text-text-muted text-[10px] uppercase">
          Reveal {focusListeningTranscriptRevealOnDemand ? "on tap" : "always"}
        </Text>
      </View>
      {activeWordbookWordsCount > 0 ? (
        <Text className="text-text-muted text-xs mb-3">
          Shared wordbook highlights active for {activeWordbookWordsCount} words.
        </Text>
      ) : null}
      {focusListeningTranscriptRevealOnDemand ? (
        <Text className="text-text-muted text-xs mb-3">
          Tap a sentence to reveal it and use quick actions without exposing the
          full transcript at once.
        </Text>
      ) : null}
    </View>
  );
}

export function UnifiedPlayerSegmentRow({
  segment,
  selected,
  wordbookHighlights,
  collocationCount,
  focusListeningTranscriptRevealOnDemand,
  onPress,
}: {
  segment: SegmentItem;
  selected: boolean;
  wordbookHighlights: Set<string>;
  collocationCount: number;
  focusListeningTranscriptRevealOnDemand: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      className={`mb-2 p-3 rounded-lg border ${
        selected
          ? "bg-accent-primary/10 border-accent-primary/40"
          : "bg-bg-elevated border-border-default"
      }`}
      style={
        selected
          ? nativeWindFallbacks.primarySelected
          : nativeWindFallbacks.borderDefault
      }
      onPress={onPress}
    >
      <Text className="text-text-muted text-[10px] mb-1">
        {Math.floor(segment.startTime)}s - {Math.floor(segment.endTime)}s
      </Text>
      {collocationCount > 0 ? (
        <Text className="text-accent-info text-[10px] mb-1 uppercase font-bold">
          {collocationCount} collocation{collocationCount > 1 ? "s" : ""}
        </Text>
      ) : null}
      {wordbookHighlights.size > 0 ? (
        <Text className="text-accent-primary text-[10px] mb-1 uppercase font-bold">
          {wordbookHighlights.size} wordbook match
          {wordbookHighlights.size > 1 ? "es" : ""}
        </Text>
      ) : null}
      {focusListeningTranscriptRevealOnDemand && !selected ? (
        <Text className="text-text-muted text-sm italic">
          Hidden until selected
        </Text>
      ) : (
        <Text className="text-text-secondary text-sm">
          {renderHighlightedText(segment.text, wordbookHighlights)}
        </Text>
      )}
    </TouchableOpacity>
  );
}
