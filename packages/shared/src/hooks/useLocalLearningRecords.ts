import { useMemo } from "react";
import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { getLocalDataRuntime } from "../localData/runtime";
import { LocalDataError } from "../localData/contracts";
import {
  highlightsLocalResource,
  wordbooksLocalResource,
} from "../localData/features/vocabulary";
import { editLocalNote, notesLocalResource } from "../localData/features/notes";
import { useLocalDataResource } from "./useLocalDataResource";
import { voiceHistoryResource } from "../localData/features/voice";

export function useSavedVoiceHistory(channel: "conversation" | "practice") {
  const resource = useMemo(() => voiceHistoryResource(channel), [channel]);
  return useLocalDataResource({ runtime: runtime(), resource });
}

function runtime() {
  const owner = getLocalDataRuntime();
  if (!owner) throw new LocalDataError("storage-unavailable");
  return owner;
}
export function useLocalHighlights(
  learningLanguage: LearningLanguage | null = DEFAULT_LEARNING_LANGUAGE,
) {
  const resource = useMemo(
    () => highlightsLocalResource(learningLanguage),
    [learningLanguage],
  );
  return useLocalDataResource({
    runtime: runtime(),
    resource,
    enabled: learningLanguage !== null,
  });
}
export function useLocalWordbooks(
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
) {
  const resource = useMemo(
    () => wordbooksLocalResource(learningLanguage),
    [learningLanguage],
  );
  return useLocalDataResource({ runtime: runtime(), resource });
}
export function useContentNotes(
  sourceType: "epub" | "plain_text",
  sourceId: string,
  limit = 200,
) {
  const resource = useMemo(
    () => notesLocalResource(sourceType, sourceId, limit),
    [sourceType, sourceId, limit],
  );
  const data = useLocalDataResource({
    runtime: runtime(),
    resource,
    enabled: !!sourceId,
  });
  return { data, actions: { edit: editLocalNote, refresh: data.refresh } };
}
