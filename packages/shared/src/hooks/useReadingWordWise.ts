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
import {
  createReadingWordWise,
  type ReadingWordWiseController,
  type ReadingWordWiseHint,
} from "../utils/readingWordWise";

export const ReadingWordWiseContext =
  createContext<ReadingWordWiseController | null>(null);
const EMPTY: readonly ReadingWordWiseHint[] = [];

export function useReadingWordWise({
  scopeKey,
  autoEnabled,
  active,
  paused = false,
  client = requestReadingWordWise,
}: {
  scopeKey: string;
  autoEnabled: boolean;
  active: boolean;
  paused?: boolean;
  client?: WordWiseClient;
}) {
  const controller = useMemo(
    () => createReadingWordWise(client),
    [client, scopeKey],
  );
  useEffect(() => {
    controller.configure({ autoEnabled, active, paused });
  }, [controller, autoEnabled, active, paused]);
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
) {
  const controller = useContext(ReadingWordWiseContext);
  const owner = useRef(Symbol("wordwise-sentence"));
  const visible = useRef(false);
  useEffect(() => {
    controller?.register(owner.current, {
      sentence,
      terms,
      sentenceIndex,
      visible: visible.current,
    });
  }, [controller, sentence, terms, sentenceIndex]);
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
