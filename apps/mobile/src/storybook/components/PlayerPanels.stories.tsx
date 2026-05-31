import { Text, View } from "react-native";

import {
  CollocationPanel,
  FocusUnclearPanel,
  SavedSentencesPanel,
  StudyBasketDrawerContent,
  StudyBasketPanel,
  UnifiedPlayerSegmentRow,
} from "../../features/player/UnifiedPlayerPanels";
import type {
  BookmarkedSentence,
  LookupItem,
  SegmentItem,
  StudyBasketItem,
  UnclearMark,
} from "../../features/player/unifiedPlayerTypes";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Components/Mobile/Player Panels",
};

export default meta;

const lookups: LookupItem[] = [
  {
    key: "attention",
    kind: "phrase",
    text: "pay close attention",
    sentence: "Careful listeners pay close attention to weak forms.",
    sentenceIndex: 0,
    sourceId: "podcast:42",
    count: 2,
  },
];

const basket: StudyBasketItem[] = [
  {
    id: "basket-1",
    text: "They learn to infer meaning from context.",
    startTime: 42,
    endTime: 48,
    segmentIndex: 3,
  },
];

const saved: BookmarkedSentence[] = [
  {
    id: "saved-1",
    text: "After the second pass, the rhythm often feels easier to follow.",
    startTime: 88,
    endTime: 96,
    segmentIndex: 7,
  },
];

const unclearMarks: UnclearMark[] = [
  {
    id: "unclear-1",
    text: "The speaker reduces the vowel before the stressed word.",
    markTime: 64,
  },
];

const segment: SegmentItem = {
  id: "seg-1",
  text: "Careful listeners pay close attention to weak forms instead of memorizing every word.",
  startTime: 32,
  endTime: 40,
  segmentIndex: 1,
};

export const StudyBasketDrawerStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3">
        <Text className="text-text-primary text-base font-bold">Populated drawer</Text>
        <StudyBasketDrawerContent
          lookupItems={lookups}
          bookmarkedSentences={saved}
          unclearMarks={unclearMarks}
          onFocusLookup={() => {}}
          onRemoveLookup={() => {}}
          onFocusBookmark={() => {}}
          onRemoveBookmark={() => {}}
          onPlayUnclearMark={() => {}}
          onRemoveUnclearMark={() => {}}
        />
      </SurfaceCard>
      <SurfaceCard variant="subtle" className="gap-3">
        <Text className="text-text-primary text-base font-bold">Empty drawer</Text>
        <StudyBasketDrawerContent
          lookupItems={[]}
          bookmarkedSentences={[]}
          unclearMarks={[]}
          onFocusLookup={() => {}}
          onRemoveLookup={() => {}}
          onFocusBookmark={() => {}}
          onRemoveBookmark={() => {}}
          onPlayUnclearMark={() => {}}
          onRemoveUnclearMark={() => {}}
        />
      </SurfaceCard>
    </View>
  ),
};

export const FocusAndCollocationPanels = {
  render: () => (
    <View className="gap-4">
      <FocusUnclearPanel
        unclearMarkAutoReplayCount={2}
        focusListeningQuickMarkEnabled
        normalizedSourceType="podcast"
        unclearMarks={unclearMarks}
        enqueuePodcastReviewPending={false}
        onEnqueuePodcastReview={() => {}}
        onMarkUnclear={() => {}}
        onFocusReplay={async () => {}}
        onReplayNextUnclear={async () => {}}
        onSetUnclearMarkAutoReplayCount={() => {}}
        onClearUnclearMarks={() => {}}
        findSegmentForMark={() => segment}
        startSegmentReplay={async () => {}}
        removeUnclearMark={() => {}}
      />
      <CollocationPanel collocationDisplayLevel="core" onChange={() => {}} />
    </View>
  ),
};

export const BasketAndSavedPanels = {
  render: () => (
    <View className="gap-4">
      <StudyBasketPanel
        studyBasket={basket}
        bookmarkedSentencesCount={saved.length}
        selectedSegmentBookmarked
        activeWordbookSet={new Set(["context", "rhythm"])}
        addToReviewPending={false}
        addCollectedToReviewPending={false}
        onAddSelectionToBasket={() => {}}
        onToggleSelectedBookmark={() => {}}
        onAddCollectedToReview={() => {}}
        onAddItemToReview={() => {}}
        onFocusItem={() => {}}
        onClearStudyBasket={() => {}}
        onRemoveStudyBasketItem={() => {}}
      />
      <SavedSentencesPanel
        bookmarkedSentences={saved}
        activeWordbookSet={new Set(["rhythm"])}
        addToReviewPending={false}
        onAddItemToReview={() => {}}
        onFocusItem={() => {}}
        onRemoveBookmark={() => {}}
      />
    </View>
  ),
};

export const SegmentRowStates = {
  render: () => (
    <SurfaceCard variant="default" className="gap-2">
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected
        isBookmarked
        wordbookHighlights={new Set(["attention", "weak"])}
        focusListeningTranscriptRevealOnDemand={false}
        onPress={() => {}}
        onToggleBookmark={() => {}}
      />
      <UnifiedPlayerSegmentRow
        segment={{ ...segment, id: "seg-2", startTime: 41, endTime: 49 }}
        selected={false}
        wordbookHighlights={new Set(["context"])}
        focusListeningTranscriptRevealOnDemand
        onPress={() => {}}
        onToggleBookmark={() => {}}
      />
    </SurfaceCard>
  ),
};
