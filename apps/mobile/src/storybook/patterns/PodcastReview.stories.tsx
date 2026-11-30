import { View } from "react-native";

import {
  PodcastReviewBody,
  PodcastReviewCompleteCard,
  PodcastReviewSignalCard,
} from "../../features/review/components/PodcastReviewParts";

const meta = {
  title: "Patterns/Mobile/Podcast Review",
};

export default meta;

const noop = () => {};

const signal = {
  sentence_text:
    "I could not quite make out the phrase because the speaker lowered her voice.",
  start_time_seconds: 184,
  end_time_seconds: 191,
};

export const HiddenAnswer = {
  render: () => (
    <View className="bg-surface-canvas p-4">
      <PodcastReviewSignalCard
        sentenceNumber={3}
        signal={signal}
        revealed={false}
        contextVisible={false}
        onReveal={noop}
        onStillUnclear={noop}
        onGotIt={noop}
      />
    </View>
  ),
};

export const RevealedSentenceContext = {
  render: () => (
    <View className="bg-surface-canvas p-4">
      <PodcastReviewSignalCard
        sentenceNumber={3}
        signal={signal}
        revealed
        contextVisible
        onReveal={noop}
        onStillUnclear={noop}
        onGotIt={noop}
      />
    </View>
  ),
};

export const CompletionState = {
  render: () => (
    <View className="gap-4 bg-surface-canvas p-4">
      <PodcastReviewCompleteCard onSaveSchedule={noop} />
      <PodcastReviewBody
        currentCount={6}
        totalCount={6}
        hardAgainCount={2}
        reviewComplete
        sentenceNumber={6}
        signal={signal}
        revealed
        contextVisible
        submitting={false}
        sessionReady
        onReveal={noop}
        onStillUnclear={noop}
        onGotIt={noop}
        onSaveSchedule={noop}
        onAbandon={noop}
      />
    </View>
  ),
};
