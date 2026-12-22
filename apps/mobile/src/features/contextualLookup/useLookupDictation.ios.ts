import { isSupportedUiLocale } from "@noquitlingo/i18n";
import { useSettingsStore } from "@noquitlingo/store";

import { useAiFeaturePermission } from "../ai-consent/useAiPermissions";
import { useNativeDictation } from "./useNativeDictation";

export function useLookupDictation(
  options: Omit<
    Parameters<typeof useNativeDictation>[0],
    "speechLocale" | "permission"
  >,
) {
  const permission = useAiFeaturePermission("dictation");
  const preference = useSettingsStore((state) => state.iosDictationLocale);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const speechLocale = isSupportedUiLocale(preference)
    ? preference
    : isSupportedUiLocale(explanationLocale)
      ? explanationLocale
      : "en-US";

  return useNativeDictation({ ...options, permission, speechLocale });
}
