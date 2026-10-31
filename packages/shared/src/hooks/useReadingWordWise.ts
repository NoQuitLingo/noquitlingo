import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { requestReadingWordWise, type WordWiseClient } from "@lumoralingo/api";
import { useUsageCapabilities } from "./useUsageCapabilities";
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
  client = requestReadingWordWise,
}: {
  scopeKey: string;
  autoEnabled: boolean;
  includeUnhighlightedCollocations?: boolean;
  active: boolean;
  paused?: boolean;
  client?: WordWiseClient;
}) {
  const usage = useUsageCapabilities();
  const generationAllowed = usage.canGenerate("text_ai");
  const usageRef = useRef(usage);
  usageRef.current = usage;
  const controller = useMemo(
    () =>
      createReadingWordWise(async (items, signal) => {
        try {
          return await client(items, signal);
        } catch (error) {
          if (!signal.aborted) usageRef.current.reportFailure("text_ai", error);
          throw error;
        }
      }),
    [client, scopeKey],
  );
  useEffect(() => {
    controller.configure({
      autoEnabled,
      includeUnhighlightedCollocations,
      active,
      paused: paused || !generationAllowed,
    });
  }, [
    controller,
    autoEnabled,
    generationAllowed,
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
