import type { UnclearMark } from "./useStudyBasket";

export function buildPodcastReviewEnqueuePayload(unclearMarks: UnclearMark[]) {
  return {
    unclear_marks: unclearMarks.map((mark) => ({
      sentence: mark.sentence,
      sentence_index: mark.sentenceIndex,
      source_id: mark.sourceId,
      marked_at_time: mark.markedAtTime,
      start_time: mark.startTime,
      end_time: mark.endTime,
      mark_count: mark.markCount,
      jump_count: mark.jumpCount,
      last_marked_at: mark.lastMarkedAt,
      auto_replay_count_used: mark.autoReplayCountUsed,
    })),
  };
}
