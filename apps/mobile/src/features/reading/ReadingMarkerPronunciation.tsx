import { useImperativeHandle, type Ref } from "react";
import { useSettingsStore } from "@lumoralingo/store";
import { useLookupPronunciation } from "../../hooks/useLookupPronunciation";

export function ReadingMarkerPronunciation({
  ref,
  enabled,
  sourceId,
}: {
  ref: Ref<(text: string) => void>;
  enabled: boolean;
  sourceId: string;
}) {
  const source = useSettingsStore((state) => state.lookupPronunciationSource);
  const serverProvider = useSettingsStore(
    (state) => state.lookupPronunciationServerProvider,
  );
  const { play } = useLookupPronunciation({
    text: null,
    enabled,
    scopeKey: sourceId,
    source,
    serverProvider,
  });

  useImperativeHandle(ref, () => (text: string) => play("auto", text), [play]);
  return null;
}
