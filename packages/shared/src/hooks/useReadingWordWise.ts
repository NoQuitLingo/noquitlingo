import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { LearningLanguage } from "@noquitlingo/language-core";
import { requestReadingWordWise } from "@noquitlingo/api";
import {
  createReadingWordWise,
  type ReadingWordWiseController,
  type ReadingWordWiseHint,
} from "../utils/readingWordWise";

export const ReadingWordWiseContext =
  createContext<ReadingWordWiseController | null>(null);
const EMPTY: readonly ReadingWordWiseHint[] = [];
const EMPTY_TERMS: readonly string[] = [];

export function useReadingWordWise({
  scopeKey,
  autoEnabled,
  includeUnhighlightedCollocations = false,
  active,
  paused = false,
  learningLanguage,
  contentLanguage,
  onUsageDenied,
  onFailure,
}: {
  scopeKey: string;
  autoEnabled: boolean;
  includeUnhighlightedCollocations?: boolean;
  active: boolean;
  paused?: boolean;
  learningLanguage: LearningLanguage | null;
  contentLanguage: string;
  onUsageDenied?: (error: unknown, automatic: boolean) => void;
  /** At most one non-denial notice per source/account until its action retries. */
  onFailure?: (retry: () => void) => void;
}) {
  const callbacks = useRef({ onUsageDenied, onFailure });
  useLayoutEffect(() => {
    callbacks.current = { onUsageDenied, onFailure };
  }, [onUsageDenied, onFailure]);
  const controller = useMemo(
    () =>
      createReadingWordWise(
        (items, signal) => {
          if (!learningLanguage) throw new RangeError("unsupported_language");
          return requestReadingWordWise(
            items,
            signal,
            learningLanguage,
            contentLanguage,
          );
        },
        (error, automatic) =>
          callbacks.current.onUsageDenied?.(error, automatic),
        (retry) => callbacks.current.onFailure?.(retry),
      ),
    [learningLanguage, contentLanguage, scopeKey],
  );
  useEffect(() => {
    controller.configure({
      autoEnabled,
      includeUnhighlightedCollocations,
      active,
      paused,
    });
  }, [
    controller,
    autoEnabled,
    includeUnhighlightedCollocations,
    active,
    paused,
  ]);
  // Teardown is source/account-owned, not a settings/scroll effect cleanup.
  useEffect(
    () => () => controller.configure({ autoEnabled: false, active: false }),
    [controller],
  );
  return { data: { controller }, actions: controller };
}

/** Subscribe only the sentence's small hint subtree, never its token renderer. */
export function useReadingWordWiseSentence(
  sentence: string,
  terms: readonly string[],
  sentenceIndex?: number,
  collocationTerms: readonly string[] = EMPTY_TERMS,
) {
  const controller = useContext(ReadingWordWiseContext);
  const owner = useRef(Symbol("wordwise-sentence"));
  const visible = useRef(false);
  useEffect(() => {
    controller?.register(owner.current, {
      sentence,
      terms,
      collocationTerms,
      sentenceIndex,
      visible: visible.current,
    });
  }, [controller, sentence, terms, collocationTerms, sentenceIndex]);
  useEffect(() => {
    const id = owner.current;
    return () => controller?.unregister(id);
  }, [controller]);
  const subscribe = useCallback(
    (listener: () => void) =>
      controller?.subscribe(sentence, listener) || (() => {}),
    [controller, sentence],
  );
  const getSnapshot = useCallback(
    () => controller?.getSnapshot(sentence) || EMPTY,
    [controller, sentence],
  );
  const hints = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setVisible = useCallback(
    (next: boolean) => {
      visible.current = next;
      controller?.setVisible(owner.current, next);
    },
    [controller],
  );
  return { data: { hints }, actions: { setVisible, retry: controller?.retry } };
}
