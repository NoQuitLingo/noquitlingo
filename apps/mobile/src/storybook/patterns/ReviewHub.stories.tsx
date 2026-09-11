import { View } from "react-native";
import { BookOpen, Brain, Headphones } from "lucide-react-native";
import { message as describeMessage } from "@lumoralingo/i18n";

import {
  ReviewModeCard,
  ReviewCachedPreviewNotice,
  ReviewHubFeedbackNotice,
  ReviewHubLoadingState,
  ReviewWorkspaceEmpty,
  type ReviewModeCardData,
} from "../../features/review/screens/ReviewHubScreen";

const meta = {
  title: "Patterns/Mobile/Review Hub",
};

export default meta;

const sentenceMode: ReviewModeCardData = {
  id: "sentence",
  title: "Sentence Review",
  shortTitle: "Sentence",
  eyebrow: "Active Recall",
  description:
    "Review due sentences with the existing recall flow, audio, context, and help actions unchanged.",
  emptyTitle: "Sentence queue is clear",
  emptyDescription:
    "There are no due sentence cards right now. Switch to another review mode if it has work ready.",
  dueCount: 14,
  startLabel: "Continue sentence review",
  fallbackLabel: "Open sentence review",
  icon: Brain,
  onStart: () => {},
};

const articleMode: ReviewModeCardData = {
  id: "reading",
  title: "Article Review",
  shortTitle: "Article",
  eyebrow: "Content Review",
  description:
    "Revisit due articles in the existing Reading experience and collect unclear words or phrases for this session.",
  emptyTitle: "Article queue is clear",
  emptyDescription:
    "No article review item is due. The next article will appear when its schedule is ready.",
  dueCount: 2,
  startLabel: "Continue article review",
  fallbackLabel: "Stay in Article review",
  clearActionLabel: "Open library",
  icon: BookOpen,
  onStart: () => {},
};

const podcastMode: ReviewModeCardData = {
  id: "podcast",
  title: "Podcast Review",
  shortTitle: "Podcast",
  eyebrow: "Listening Review",
  description:
    "Continue the existing podcast review flow for enrolled episodes without changing playback or transcript behavior.",
  emptyTitle: "Podcast queue is clear",
  emptyDescription:
    "No podcast episode is due. Podcast review will appear here when the current schedule is ready.",
  dueCount: 0,
  startLabel: "Continue podcast review",
  fallbackLabel: "Stay in Podcast review",
  clearActionLabel: "Open podcasts",
  icon: Headphones,
  onStart: () => {},
};

const activeModes: ReviewModeCardData[] = [
  sentenceMode,
  articleMode,
  podcastMode,
];

const allClearModes: ReviewModeCardData[] = [
  {
    ...sentenceMode,
    dueCount: 0,
  },
  {
    ...articleMode,
    dueCount: 0,
  },
  {
    ...podcastMode,
    dueCount: 0,
  },
];

const activePodcastMode: ReviewModeCardData = {
  ...podcastMode,
  dueCount: 3,
};

export const ModeCardStates = {
  render: () => (
    <View className="gap-4">
      {activeModes.map((mode) => (
        <ReviewModeCard key={mode.id} mode={mode} />
      ))}
    </View>
  ),
};

export const ActiveReviewModes = {
  render: () => (
    <View className="gap-4">
      <ReviewModeCard mode={sentenceMode} />
      <ReviewModeCard mode={articleMode} />
      <ReviewModeCard mode={activePodcastMode} />
    </View>
  ),
};

export const EmptyReviewStates = {
  render: () => (
    <View className="gap-4">
      <ReviewWorkspaceEmpty />
      {allClearModes.map((mode) => (
        <ReviewModeCard key={mode.id} mode={mode} />
      ))}
    </View>
  ),
};

export const LoadingAndCachedRecoveryStates = {
  render: () => (
    <View className="gap-4">
      <ReviewCachedPreviewNotice />
      <ReviewHubLoadingState />
      <ReviewHubFeedbackNotice
        message={describeMessage("learning:reviewHub.unavailableMessage")}
        tone="error"
        onRetry={() => {}}
      />
      <ReviewHubFeedbackNotice
        message={describeMessage("learning:reviewHub.podcast.partialWarning")}
        tone="warning"
        onRetry={() => {}}
      />
    </View>
  ),
};

export const LoadingAndCachedRecoveryStatesDark = {
  ...LoadingAndCachedRecoveryStates,
  parameters: { theme: "dark" },
};
