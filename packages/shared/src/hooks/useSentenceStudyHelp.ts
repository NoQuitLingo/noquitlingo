import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { sentenceStudyApi, type StudyLearningInput } from "@lumoralingo/api";
import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { resolveTeachingLanguage } from "../language/learningLanguage";
import type { SentenceHelpMode, SentenceHelpTarget } from "./useSentenceHelp";

type StudyHelpTarget = Omit<SentenceHelpTarget, "learningLanguage"> & {
  sentenceIndex: number;
  learningLanguage?: LearningLanguage | null;
};

export type SentenceStudyAnswer = Pick<
  StudyLearningInput,
  | "initial_response"
  | "unclear_choice"
  | "simplified_response"
  | "interaction_events"
>;

type StudyHelpPopup = {
  target: SentenceHelpTarget & { sentenceIndex: number };
  isCurrent: () => boolean;
  beforeReveal: () => Promise<boolean>;
};

type StudyHelpEvidence = {
  key: string;
  enrolled: boolean;
  saving?: Promise<boolean>;
  lastMode?: SentenceHelpMode;
  requests: Array<{
    action: "sentence_help_requested";
    mode: SentenceHelpMode;
    timestamp: number;
  }>;
};

/** Owns explicit confusion on one Study item, independent of the popup's lifetime. */
export function useSentenceStudyHelp(
  learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
) {
  const [popup, setPopup] = useState<StudyHelpPopup | null>(null);
  const active = useRef<StudyHelpPopup | null>(null);
  const evidence = useRef<StudyHelpEvidence | null>(null);

  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    [],
  );

  const close = useCallback(() => {
    active.current = null;
    setPopup(null);
  }, []);
  const reset = useCallback(() => {
    close();
    evidence.current = null;
  }, [close]);
  const isOpen = useCallback(() => active.current !== null, []);

  const open = useCallback(
    (
      target: StudyHelpTarget,
      itemCurrent: () => boolean,
      highlightedItems: string[],
      onEnrollmentError: (error: unknown) => void,
    ) => {
      const requested =
        target.learningLanguage === undefined
          ? learningLanguage
          : target.learningLanguage;
      const { learningLanguage: language, contentLanguage } =
        resolveTeachingLanguage(target.contentLanguage, requested);
      if (
        !language ||
        language !== requested ||
        active.current ||
        !target.text.trim() ||
        !itemCurrent()
      )
        return false;
      const key = JSON.stringify([
        target.key,
        language,
        contentLanguage,
        target.revision,
        target.sentenceIndex,
      ]);
      const item: StudyHelpEvidence =
        evidence.current?.key === key
          ? evidence.current
          : { key, enrolled: false, requests: [] };
      const intent = {
        learning_language: language,
        content_language: contentLanguage,
        source_id: target.sourceId,
        content_revision: target.revision ?? undefined,
        sentence_index: target.sentenceIndex,
        sentence_text: target.text,
        reason: "sentence_unclear" as const,
        highlighted_items: [...highlightedItems],
        difficulty_type: "meaning",
      };
      evidence.current = item;

      const enroll = () => {
        if (item.enrolled) return Promise.resolve(true);
        if (!itemCurrent()) return Promise.resolve(false);
        // A retry waits for the same in-flight write; mode changes never enroll again.
        item.saving ??= sentenceStudyApi.recordReviewEvidence(intent).then(
          () => {
            item.enrolled = true;
            item.saving = undefined;
            return true;
          },
          (error) => {
            item.saving = undefined;
            if (itemCurrent()) onEnrollmentError(error);
            return false;
          },
        );
        return item.saving;
      };
      let initialWrite: Promise<boolean> | undefined = enroll();
      const session: StudyHelpPopup = {
        target: { ...target, learningLanguage: language, contentLanguage },
        isCurrent: () => active.current === session && itemCurrent(),
        beforeReveal: () => {
          const writing = initialWrite ?? enroll();
          initialWrite = undefined;
          return writing;
        },
      };
      active.current = session;
      setPopup(session);
      return true;
    },
    [learningLanguage],
  );

  const noteMode = useCallback((mode: SentenceHelpMode) => {
    const item = evidence.current;
    if (!item || !active.current?.isCurrent()) return;
    item.lastMode = mode;
    // The answer retains which help was requested without persisting transport
    // stages or unbounded repetitions. Analytics can count individual requests.
    if (!item.requests.some((request) => request.mode === mode))
      item.requests.push({
        action: "sentence_help_requested",
        mode,
        timestamp: Date.now(),
      });
  }, []);
  const getAnswer = useCallback((): {
    record: SentenceStudyAnswer;
    helpMode?: SentenceHelpMode;
  } => {
    const item = evidence.current;
    return item
      ? {
          record: {
            initial_response: "unclear",
            unclear_choice: "meaning",
            simplified_response: "got_it",
            interaction_events: [...item.requests],
          },
          helpMode: item.lastMode,
        }
      : { record: { initial_response: "clear" } };
  }, []);

  return { popup, open, close, reset, isOpen, noteMode, getAnswer };
}
