import { ScrollView, View } from "react-native";

import {
  WeakPointItemCard,
  WeakPointsEmptyState,
  getWeakPointItemKey,
  type WeakPointItem,
} from "../../features/weak-points/WeakPointsCards";
import { spacingTokens } from "../../styles/tokens";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Weak Points",
};

export default meta;

const noop = () => {};

const wordItem: WeakPointItem = {
  text: "consolidate",
  item_type: "word",
  encounter_count: 4,
  last_seen_at: "2026-05-28T10:15:00Z",
  in_review_queue: true,
  source_types: ["reading", "sentence_study"],
  next_due_at: "2026-06-03T09:00:00Z",
  review_count: 2,
  sample_contexts: [
    {
      source_type: "reading",
      source_id: "essay:quiet-systems/chapter-2",
      context_sentence:
        "The team needed one quiet week to consolidate the notes, compare the trade-offs, and turn scattered observations into a practical plan.",
      seen_at: "2026-05-28T10:15:00Z",
    },
  ],
};

const phraseItem: WeakPointItem = {
  text: "come to terms with",
  item_type: "phrase",
  encounter_count: 3,
  last_seen_at: "2026-05-30T16:45:00Z",
  in_review_queue: false,
  source_types: ["podcast", "reading"],
  next_due_at: null,
  review_count: 0,
  sample_contexts: [
    {
      source_type: "podcast",
      source_id: "slow-radio:episode-18",
      context_sentence:
        "It took her a long time to come to terms with the fact that fluency grows through repeated, imperfect attempts.",
      seen_at: "2026-05-30T16:45:00Z",
    },
  ],
};

const expandedItem: WeakPointItem = {
  ...wordItem,
  text: "negotiate",
  encounter_count: 7,
  source_types: ["reading", "review", "sentence_study"],
  sample_contexts: [
    {
      source_type: "reading",
      source_id: "article:workplace-dialogues/unit-4",
      context_sentence:
        "Rather than reject the proposal outright, Maya tried to negotiate a smaller deadline change that would protect the launch while giving the design team enough time to fix the accessibility issues.",
      seen_at: "2026-05-29T08:30:00Z",
    },
    {
      source_type: "sentence_study",
      source_id: "story:city-council/session-12",
      context_sentence:
        "The council members had to negotiate not only the budget, but also the public meaning of every compromise they made during the meeting.",
      seen_at: "2026-05-31T12:20:00Z",
    },
  ],
};

const highEncounterItem: WeakPointItem = {
  text: "notwithstanding",
  item_type: "word",
  encounter_count: 29,
  last_seen_at: "2026-05-31T21:10:00Z",
  in_review_queue: true,
  source_types: ["reading", "audiobook", "sentence_study", "review"],
  next_due_at: "2026-06-01T22:00:00Z",
  review_count: 6,
  sample_contexts: [
    {
      source_type: "audiobook",
      source_id: "graded-classics:chapter-9",
      context_sentence:
        "Notwithstanding the captain's confidence, the crew noticed that the weather had begun to change in small but unmistakable ways.",
      seen_at: "2026-05-31T21:10:00Z",
    },
  ],
};

const expandedContextKeys = new Set([
  `${getWeakPointItemKey(expandedItem)}:ctx:0`,
]);

function StoryFrame({ children }: { children: React.ReactNode }) {
  const { surfaces } = useMobileTheme();
  return (
    <View style={surfaces.page} className="p-4">
      {children}
    </View>
  );
}

function StoryScroll({ children }: { children: React.ReactNode }) {
  const { surfaces } = useMobileTheme();
  return (
    <ScrollView
      style={surfaces.page}
      contentContainerStyle={{ padding: spacingTokens.lg }}
    >
      {children}
    </ScrollView>
  );
}

export const WordItem = {
  render: () => (
    <StoryFrame>
      <WeakPointItemCard
        item={wordItem}
        expanded={false}
        onToggleExpanded={noop}
      />
    </StoryFrame>
  ),
};

export const PhraseItem = {
  render: () => (
    <StoryFrame>
      <WeakPointItemCard
        item={phraseItem}
        expanded={false}
        onToggleExpanded={noop}
      />
    </StoryFrame>
  ),
};

export const ExpandedContexts = {
  render: () => (
    <StoryScroll>
      <WeakPointItemCard
        item={expandedItem}
        expanded
        expandedContextKeys={expandedContextKeys}
        onToggleExpanded={noop}
        onToggleContextExpanded={noop}
      />
    </StoryScroll>
  ),
};

export const ManyEncounters = {
  render: () => (
    <StoryFrame>
      <WeakPointItemCard
        item={highEncounterItem}
        expanded
        onToggleExpanded={noop}
        onToggleContextExpanded={noop}
      />
    </StoryFrame>
  ),
};

export const EmptyState = {
  render: () => (
    <StoryFrame>
      <WeakPointsEmptyState />
    </StoryFrame>
  ),
};
