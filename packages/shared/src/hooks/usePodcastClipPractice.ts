import { authService } from "@noquitlingo/api";
import { useMemo } from "react";
import type { LearningLanguage } from "@noquitlingo/language-core";
import {
  savePodcastClipPractice,
  type PodcastClipPracticeEvidence,
} from "../localData/features/podcastClips";
import { getPodcastClipPlanScopeKey } from "../utils/podcastClipPlan";

interface PracticeRange {
  startTime: number;
  endTime: number;
}

interface PracticeSentence extends PracticeRange {
  sentenceIndex: number;
}

const RETURN_WINDOW_MS = 40_000;
const RETURN_THRESHOLD = 3;
const MAX_INLINE_OBSERVATIONS = 32;

export function usePodcastClipPractice(
  episodeId: number | null,
  transcriptRevision: string | null | undefined,
  learningLanguage: LearningLanguage | null,
) {
  return useMemo(() => {
    const sessionKey = getPodcastClipPlanScopeKey(episodeId);
    let current: (() => boolean) | undefined;
    const recorded = new Set<string>();
    const returns = new Map<number, number[]>();
    const observations: PodcastClipPracticeEvidence[] = [];

    function admit() {
      if (!sessionKey || !authService.getSessionScope()) return false;
      if (!current?.()) {
        current = authService.captureLocalAdmissionGuard();
        recorded.clear();
        returns.clear();
        observations.length = 0;
      }
      return true;
    }

    function record(
      kind: PodcastClipPracticeEvidence["kind"],
      { startTime, endTime }: PracticeRange,
      sentenceIndex?: number,
    ) {
      if (episodeId == null || !sessionKey || !learningLanguage || !admit())
        return;
      if (
        !Number.isFinite(startTime) ||
        !Number.isFinite(endTime) ||
        startTime < 0 ||
        endTime <= startTime ||
        (sentenceIndex != null &&
          (!Number.isSafeInteger(sentenceIndex) || sentenceIndex < 0))
      )
        return;
      const target =
        sentenceIndex != null
          ? `sentence:${sentenceIndex}`
          : `ab:${Math.round(startTime * 1000)}:${Math.round(endTime * 1000)}`;
      const key = `practice:${transcriptRevision || "legacy"}:${kind}:${target}`;
      if (recorded.has(key)) return;
      recorded.add(key);
      const evidence: PodcastClipPracticeEvidence = {
        learning_language: learningLanguage,
        transcript_revision: transcriptRevision ?? null,
        session_key: sessionKey,
        evidence_key: key,
        kind,
        observed_at: new Date().toISOString(),
        position_seconds:
          sentenceIndex == null ? (startTime + endTime) / 2 : startTime,
        start_seconds: startTime,
        end_seconds: endTime,
        ...(sentenceIndex == null ? {} : { sentence_index: sentenceIndex }),
        occurrence_count: kind === "repeated_replay" ? RETURN_THRESHOLD : 1,
        metadata: transcriptRevision
          ? { transcript_revision: transcriptRevision }
          : {},
      };
      observations.push(evidence);
      if (observations.length > MAX_INLINE_OBSERVATIONS) observations.shift();
      void savePodcastClipPractice(episodeId, evidence).catch(() => {
        // The next plan request can still submit the observation.
      });
    }

    return {
      reveal(location: PracticeSentence) {
        record("subtitle_reveal", location, location.sentenceIndex);
      },
      loop(location: PracticeRange & { sentenceIndex?: number }) {
        record("practice_loop", location, location.sentenceIndex);
      },
      returnTo(location: PracticeSentence) {
        if (!admit()) return;
        const now = Date.now();
        const times = (returns.get(location.sentenceIndex) ?? []).filter(
          (time) => now - time <= RETURN_WINDOW_MS,
        );
        times.push(now);
        returns.set(location.sentenceIndex, times.slice(-RETURN_THRESHOLD));
        if (times.length >= RETURN_THRESHOLD) {
          record("repeated_replay", location, location.sentenceIndex);
        }
      },
      getObservations() {
        return current?.() ? [...observations] : [];
      },
    };
  }, [episodeId, learningLanguage, transcriptRevision]);
}
