import type { ReadingReviewSignalPayload } from "../../features/reading/readingReviewSignals";
import { ReadingReviewSheet } from "../../features/reading/native/ReadingReviewSheet";

const meta = {
  title: "Patterns/Mobile/Reading Review Sheet",
};

export default meta;

const noop = () => {};
const storyTitle =
  "Listening for Meaning in Fast, Connected Workplace Conversations";

const collectedSignals: ReadingReviewSignalPayload[] = [
  {
    signal_key: "word::reduced::2",
    query_type: "word",
    normalized_query: "reduced",
    sentence_index: 2,
    sentence_text:
      "Function words are often reduced when the speaker moves quickly toward the main idea.",
    observed_at: "2026-08-15T09:00:00Z",
    metadata: {},
  },
  {
    signal_key: "phrase::pick-up-on::4",
    query_type: "phrase",
    normalized_query: "pick up on",
    sentence_index: 4,
    sentence_text:
      "Experienced listeners pick up on the speaker's intention before every individual word becomes clear.",
    observed_at: "2026-08-15T09:01:00Z",
    metadata: {},
  },
  {
    signal_key: "word::underlying::6",
    query_type: "word",
    normalized_query: "underlying",
    sentence_index: 6,
    sentence_text:
      "The underlying message remains stable even when several sounds disappear or connect.",
    observed_at: "2026-08-15T09:02:00Z",
    metadata: {},
  },
  {
    signal_key: "phrase::in-real-time::8",
    query_type: "phrase",
    normalized_query: "in real time",
    sentence_index: 8,
    sentence_text:
      "The goal is to recognize the phrase in real time without translating it word by word.",
    observed_at: "2026-08-15T09:03:00Z",
    metadata: {},
  },
  {
    signal_key: "word::anticipate::10",
    query_type: "word",
    normalized_query: "anticipate",
    sentence_index: 10,
    sentence_text:
      "Context lets you anticipate what the speaker is likely to say next.",
    observed_at: "2026-08-15T09:04:00Z",
    metadata: {},
  },
];

interface ReviewSheetFixtureProps {
  reviewSessionId: number | null;
  isReviewSessionLoading?: boolean;
  isReviewSubmitting?: boolean;
  signals?: ReadingReviewSignalPayload[];
}

function ReviewSheetFixture({
  reviewSessionId,
  isReviewSessionLoading = false,
  isReviewSubmitting = false,
  signals = collectedSignals,
}: ReviewSheetFixtureProps) {
  return (
    <ReadingReviewSheet
      visible
      title={storyTitle}
      reviewSessionId={reviewSessionId}
      isReviewSessionLoading={isReviewSessionLoading}
      isReviewSubmitting={isReviewSubmitting}
      signals={signals}
      onClose={noop}
      onJumpToSentence={noop}
      onComplete={noop}
    />
  );
}

export const ActiveWithCollectedSignals = {
  render: () => <ReviewSheetFixture reviewSessionId={1402} />,
};

export const ActiveEmpty = {
  render: () => <ReviewSheetFixture reviewSessionId={1402} signals={[]} />,
};

export const StartingSession = {
  render: () => (
    <ReviewSheetFixture
      reviewSessionId={null}
      isReviewSessionLoading
      signals={collectedSignals.slice(0, 2)}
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
      signals={collectedSignals.slice(0, 2)}
    />
  ),
};
