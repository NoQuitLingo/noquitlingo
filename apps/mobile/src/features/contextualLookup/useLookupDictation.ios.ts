import { isSupportedUiLocale } from "@lumoralingo/i18n";
import { useSettingsStore } from "@lumoralingo/store";

import { useNativeDictation } from "./useNativeDictation";

export function useLookupDictation(
  options: Omit<Parameters<typeof useNativeDictation>[0], "speechLocale">,
) {
  const preference = useSettingsStore((state) => state.iosDictationLocale);
  const explanationLocale = useSettingsStore(
    (state) => state.explanationLocale,
  );
  const speechLocale = isSupportedUiLocale(preference)
    ? preference
    : isSupportedUiLocale(explanationLocale)
      ? explanationLocale
      : "en-US";

  return useNativeDictation({ ...options, speechLocale });
}
