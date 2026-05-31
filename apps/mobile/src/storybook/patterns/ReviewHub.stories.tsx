import { View } from "react-native";
import { BookOpen, Brain, Headphones } from "lucide-react-native";

import {
  ReviewModeCard,
  type ReviewModeCardData,
} from "../../features/review/screens/ReviewHubScreen";

const meta = {
  title: "Patterns/Mobile/Review Hub",
};

export default meta;

const modes: ReviewModeCardData[] = [
  {
    id: "sentence",
    title: "Sentence Review",
    shortTitle: "Sentence",
    description: "Revisit sentence-level vocabulary, grammar, and highlighted weak points.",
    dueCount: 14,
    queueMeta: "14 due now",
    queueMetaCompact: "14 due",
    details: ["~5 min", "SM-2 queue", "mixed highlights"],
    startLabel: "Start review",
    secondaryLabel: "Settings",
    secondaryText: "Tune review workload and highlight behavior.",
    icon: Brain,
    onStart: () => {},
    onSecondary: () => {},
  },
  {
    id: "reading",
    title: "Reading Review",
    shortTitle: "Reading",
    description: "Return to completed chapters and review the content-level signal trail.",
    dueCount: 2,
    queueMeta: "2 due now",
    queueMetaCompact: "2 due",
    details: ["~10 min", "2 enrolled", "chapter recall"],
    startLabel: "Review chapters",
    secondaryLabel: "Library",
    secondaryText: "Browse all reading sources and completion states.",
    icon: BookOpen,
    onStart: () => {},
    onSecondary: () => {},
  },
  {
    id: "podcast",
    title: "Podcast Review",
    shortTitle: "Podcast",
    description: "Replay unclear marks from intensive listening sessions.",
    dueCount: 0,
    queueMeta: "Nothing due now",
    queueMetaCompact: "0 due",
    details: ["Anytime", "manual enroll", "unclear marks"],
    startLabel: "Open practice",
    secondaryLabel: "Podcasts",
    secondaryText: "Enroll podcast episodes after intensive listening.",
    icon: Headphones,
    onStart: () => {},
    onSecondary: () => {},
  },
];

export const ModeCardStates = {
  render: () => (
    <View className="gap-4">
      {modes.map((mode) => (
        <ReviewModeCard key={mode.id} mode={mode} />
      ))}
    </View>
  ),
};
