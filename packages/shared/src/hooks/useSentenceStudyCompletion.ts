import { useCallback, useEffect, useRef, useState } from "react";
import { CacheReadError } from "../clientCache/errors";
import {
  readSentenceStudyHighlights,
  type SentenceStudyHighlights,
  type StudyHighlightsLoader,
} from "../utils/readSentenceStudyHighlights";

export type SentenceStudyCompletionState =
  | { status: "idle" | "loading" | "error"; data: null }
  | { status: "ready"; data: SentenceStudyHighlights };
type Target = {
  learningLanguage:
    import("@lumoralingo/language-core").LearningLanguage | null;
  sourceId: string;
  totalSentences: number;
  isCurrent: () => boolean;
  onDenied?: (status: 401 | 403 | 404) => void;
};

/** A summary retry is a read, never an answer replay or a session restart. The
 * caller commits COMPLETED immediately after its successful learning write. */
export function useSentenceStudyCompletion(load: StudyHighlightsLoader) {
  const [state, setState] = useState<SentenceStudyCompletionState>({
    status: "idle",
    data: null,
  });
  const target = useRef<Target | null>(null);
  const active = useRef<AbortController | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      active.current?.abort();
      active.current = null;
      target.current = null;
    };
  }, []);
  const reset = useCallback(() => {
    active.current?.abort();
    active.current = null;
    target.current = null;
    if (alive.current) setState({ status: "idle", data: null });
  }, []);
  const start = useCallback(
    async (next: Target) => {
      if (!alive.current || !next.isCurrent()) return;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      target.current = next;
      const current = () =>
        alive.current &&
        active.current === controller &&
        !controller.signal.aborted &&
        next.isCurrent();
      setState({ status: "loading", data: null });
      try {
        if (!next.learningLanguage) throw new CacheReadError("unavailable");
        const data = await readSentenceStudyHighlights(
          load,
          next.sourceId,
          next.totalSentences,
          controller.signal,
          next.learningLanguage,
        );
        if (current()) setState({ status: "ready", data });
      } catch (error) {
        if (!current()) return;
        setState({ status: "error", data: null });
        if (error instanceof CacheReadError) {
          const status =
            error.code === "unauthorized"
              ? 401
              : error.code === "forbidden"
                ? 403
                : error.code === "not-found"
                  ? 404
                  : null;
          if (status) next.onDenied?.(status);
        }
      }
    },
    [load],
  );
  const retry = useCallback(() => {
    if (target.current) return start(target.current);
    return Promise.resolve();
  }, [start]);
  return { state, start, reset, retry };
}
