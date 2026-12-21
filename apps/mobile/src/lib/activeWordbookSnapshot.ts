import {
  buildEffectiveHighlightSets,
  useLocalHighlights,
} from "@lumoralingo/shared";
import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import {
  canChangeHighlightSnapshot,
  getLocalDataRuntime,
  highlightsLocalResource,
  type LocalDataRuntime,
} from "@lumoralingo/shared/local-data";
import type { HighlightStateResponse } from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useMemo, useSyncExternalStore } from "react";

const EMPTY_SNAPSHOT: HighlightStateResponse = {
  schema_version: 3,
  learning_language: DEFAULT_LEARNING_LANGUAGE,
  revision: "v3:empty",
  generated_at: new Date(0).toISOString(),
  wordbook: { words: [], phrases: [] },
  unfamiliar: { words: [], phrases: [] },
  mastered: { words: [], phrases: [] },
};
let generation = 0;
let currentSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();
const publish = (snapshot: HighlightStateResponse) => {
  currentSnapshot = snapshot;
  useSettingsStore.getState().setActiveWordbookWords(snapshot.wordbook.words);
  useSettingsStore
    .getState()
    .setActiveWordbookPhrases(snapshot.wordbook.phrases);
  listeners.forEach((listener) => listener());
};
export const getHighlightStateSnapshot = () => currentSnapshot;
export const getEffectiveHighlightSetsSnapshot = () =>
  buildEffectiveHighlightSets(currentSnapshot);
export const subscribeHighlightState = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useEffectiveHighlightSets = (
  learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
) => {
  const extra = useLocalHighlights(
    learningLanguage === DEFAULT_LEARNING_LANGUAGE ? null : learningLanguage,
  );
  const snapshot = useSyncExternalStore(
    subscribeHighlightState,
    getHighlightStateSnapshot,
    getHighlightStateSnapshot,
  );
  const value =
    learningLanguage === DEFAULT_LEARNING_LANGUAGE ? snapshot : extra.data;
  return useMemo(
    () =>
      buildEffectiveHighlightSets(
        value && value.learning_language === learningLanguage
          ? value
          : {
              ...EMPTY_SNAPSHOT,
              learning_language: learningLanguage ?? DEFAULT_LEARNING_LANGUAGE,
            },
      ),
    [value, learningLanguage],
  );
};
export const detachActiveWordbookSnapshot = () => {
  generation++;
  publish(EMPTY_SNAPSHOT);
};

async function restore(
  runtime: LocalDataRuntime,
  isCurrent: () => boolean = () => true,
) {
  const selected = ++generation,
    admission = runtime.getAdmission();
  if (!admission) {
    publish(EMPTY_SNAPSHOT);
    return false;
  }
  const value = await highlightsLocalResource().read(await runtime.context());
  if (
    !isCurrent() ||
    selected !== generation ||
    admission.scope !== runtime.getAdmission()?.scope ||
    admission.epoch !== runtime.getAdmission()?.epoch
  )
    return false;
  // Missing preparation data is not an authoritative empty publication.
  if (value.data) publish(value.data);
  return !!value.data;
}
/** Bootstrap binds once. This is an in-memory subscriber; client-data owns all
 * durable highlights. A → B → A retires observations even if scope strings match. */
export function bindActiveWordbookSnapshot(runtime: LocalDataRuntime) {
  let admission = runtime.getAdmission();
  let flight: { dirty: boolean } | undefined;
  const reread = () => {
    if (flight) {
      flight.dirty = true;
      generation++; // The running read predates this commit; do not publish it.
      return;
    }
    const owner = { dirty: false };
    flight = owner;
    void (async () => {
      try {
        do {
          owner.dirty = false;
          await restore(runtime, () => flight === owner).catch(() => undefined);
        } while (flight === owner && owner.dirty);
      } finally {
        // End ownership in the same turn as the final dirty check. A separate
        // Promise.finally leaves a gap where a publication can lose its reread.
        if (flight === owner) flight = undefined;
      }
    })();
  };
  const unsubscribe = runtime.subscribe((event) => {
    const current = runtime.getAdmission();
    if (
      admission?.scope !== current?.scope ||
      admission?.epoch !== current?.epoch
    ) {
      admission = current;
      flight = undefined; // New admission must not wait for the retired read.
      detachActiveWordbookSnapshot();
      if (current) reread();
      return;
    }
    // Sync-status notifications do not revoke admitted highlight data. A commit
    // rereads in place; a transient failure leaves the previous snapshot usable.
    if (
      event?.kind === "commit" &&
      event.scope === admission?.scope &&
      canChangeHighlightSnapshot(event)
    )
      reread();
  });
  return () => {
    flight = undefined;
    unsubscribe();
  };
}
export const refreshActiveWordbookSnapshot = async (): Promise<boolean> => {
  const runtime = getLocalDataRuntime();
  if (!runtime) return false;
  const epoch = runtime.getAdmission()?.epoch;
  const restored = await restore(runtime);
  if (epoch !== runtime.getAdmission()?.epoch) return false;
  const refreshing = runtime.synchronize(highlightsLocalResource(), true);
  if (restored) {
    void refreshing.catch(() => undefined);
    return true;
  }
  await refreshing;
  return restore(runtime);
};
