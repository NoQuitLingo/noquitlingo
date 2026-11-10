import { isSupportedUiLocale } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSettingsStore } from "@lumoralingo/store";

import { useNativeDictation } from "./useNativeDictation";

export function useLookupDictation(
  options: Omit<Parameters<typeof useNativeDictation>[0], "speechLocale">,
) {
  const { locale } = useI18n();
  const preference = useSettingsStore((state) => state.iosDictationLocale);
  const speechLocale = isSupportedUiLocale(preference)
    ? preference
    : isSupportedUiLocale(locale)
      ? locale
      : "en-US";

  return useNativeDictation({ ...options, speechLocale });
}
