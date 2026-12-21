import { useImperativeHandle, type Ref } from "react";
import { useSettingsStore } from "@lumoralingo/store";
import { useLookupPronunciation } from "../../hooks/useLookupPronunciation";

export function ReadingMarkerPronunciation({
  ref,
  learningLanguage,
  enabled,
  sourceId,
}: {
  ref: Ref<(text: string) => void>;
  learningLanguage?: string | null;
  enabled: boolean;
  sourceId: string;
}) {
  const source = useSettingsStore((state) => state.lookupPronunciationSource);
  const serverProvider = useSettingsStore(
    (state) => state.lookupPronunciationServerProvider,
  );
  const { play } = useLookupPronunciation({
    text: null,
    learningLanguage,
    enabled,
    scopeKey: sourceId,
    source,
    serverProvider,
  });

  useImperativeHandle(ref, () => (text: string) => play("auto", text), [play]);
  return null;
}
