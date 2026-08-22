import type { ReadingReviewAgendaItem } from "../../features/reading/readingReviewNavigation";
import { ReadingReviewSheet } from "../../features/reading/native/ReadingReviewSheet";

const meta = {
  title: "Patterns/Mobile/Reading Review Sheet",
};

export default meta;

const noop = () => {};
const storyTitle =
  "Listening for Meaning in Fast, Connected Workplace Conversations";

const reviewTargets: ReadingReviewAgendaItem[] = [
  {
    key: '[2,"word","reduced"]',
    queryType: "word",
    text: "reduced",
    sentenceIndex: 2,
    sentenceText:
      "Function words are often reduced when the speaker moves quickly toward the main idea.",
    wasLookedUpAgain: true,
  },
  {
    key: '[4,"phrase","pick up on"]',
    queryType: "phrase",
    text: "pick up on",
    sentenceIndex: 4,
    sentenceText:
      "Experienced listeners pick up on the speaker's intention before every individual word becomes clear.",
    wasLookedUpAgain: false,
  },
  {
    key: '[6,"word","underlying"]',
    queryType: "word",
    text: "underlying",
    sentenceIndex: 6,
    sentenceText:
      "The underlying message remains stable even when several sounds disappear or connect.",
    wasLookedUpAgain: false,
  },
  {
    key: '[8,"phrase","in real time"]',
    queryType: "phrase",
    text: "in real time",
    sentenceIndex: 8,
    sentenceText:
      "The goal is to recognize the phrase in real time without translating it word by word.",
    wasLookedUpAgain: true,
  },
  {
    key: '[10,"word","anticipate"]',
    queryType: "word",
    text: "anticipate",
    sentenceIndex: 10,
    sentenceText:
      "Context lets you anticipate what the speaker is likely to say next.",
    wasLookedUpAgain: false,
  },
];

interface ReviewSheetFixtureProps {
  reviewSessionId: number | null;
  isReviewSessionLoading?: boolean;
  isReviewSubmitting?: boolean;
  targets?: ReadingReviewAgendaItem[];
  savedLookupCount?: number;
}

function ReviewSheetFixture({
  reviewSessionId,
  isReviewSessionLoading = false,
  isReviewSubmitting = false,
  targets = reviewTargets,
  savedLookupCount = 2,
}: ReviewSheetFixtureProps) {
  return (
    <ReadingReviewSheet
      visible
      title={storyTitle}
      reviewSessionId={reviewSessionId}
      isReviewSessionLoading={isReviewSessionLoading}
      isReviewSubmitting={isReviewSubmitting}
      targets={targets}
      savedLookupCount={savedLookupCount}
      onClose={noop}
      onJumpToSentence={noop}
      onComplete={noop}
    />
  );
}

export const ActiveWithReviewTargets = {
  render: () => <ReviewSheetFixture reviewSessionId={1402} />,
};

export const ActiveEmpty = {
  render: () => (
    <ReviewSheetFixture
      reviewSessionId={1402}
      targets={[]}
      savedLookupCount={0}
    />
  ),
};

export const StartingSession = {
  render: () => (
    <ReviewSheetFixture
      reviewSessionId={null}
      isReviewSessionLoading
      targets={reviewTargets.slice(0, 2)}
    />
  ),
};

export const SubmittingCompletion = {
  render: () => (
    <ReviewSheetFixture reviewSessionId={1402} isReviewSubmitting />
  ),
};

export const SessionUnavailable = {
  render: () => (
    <ReviewSheetFixture
      reviewSessionId={null}
      targets={reviewTargets.slice(0, 2)}
    />
  ),
};
