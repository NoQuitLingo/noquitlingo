import { getLocales } from "expo-localization";
import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
  createI18nRuntime,
  isUiLocalePreference,
  resolveUiLocale,
  writeStoredUiLocalePreference,
  type I18nRuntime,
  type LocaleResolution,
  type UiLocalePreference,
  type UiLocalePreferenceStorage,
} from "@lumoralingo/i18n";

import { mobileStorage } from "../lib/mmkvStorage";

const MOBILE_SETTINGS_STORAGE_KEY = "lumoralingo-settings";

let mobileI18nRuntime: I18nRuntime | null = null;

export function readMobilePreferredLanguages(): readonly string[] {
  try {
    return getLocales().flatMap((locale) =>
      locale.languageTag ? [locale.languageTag] : [],
    );
  } catch {
    // Expo localization is unavailable in non-native bootstrap contexts such
    // as unit tests; locale resolution will use the supported default.
    return [];
  }
}

export function readMobileUiLocalePreference(
  storage: Pick<UiLocalePreferenceStorage, "getItem"> = mobileStorage,
): UiLocalePreference {
  try {
    const bootstrapValue = storage.getItem(UI_LOCALE_BOOTSTRAP_STORAGE_KEY);
    if (isUiLocalePreference(bootstrapValue)) return bootstrapValue;

    const settingsValue = storage.getItem(MOBILE_SETTINGS_STORAGE_KEY);
    if (!settingsValue) return DEFAULT_UI_LOCALE_PREFERENCE;
    const parsed = JSON.parse(settingsValue) as {
      state?: { uiLocalePreference?: unknown };
    };
    return isUiLocalePreference(parsed.state?.uiLocalePreference)
      ? parsed.state.uiLocalePreference
      : DEFAULT_UI_LOCALE_PREFERENCE;
  } catch {
    return DEFAULT_UI_LOCALE_PREFERENCE;
  }
}

export async function initializeMobileI18n({
  storage = mobileStorage,
  preferredLanguages = readMobilePreferredLanguages(),
}: {
  storage?: UiLocalePreferenceStorage;
  preferredLanguages?: readonly string[];
} = {}): Promise<{
  runtime: I18nRuntime;
  resolution: LocaleResolution;
}> {
  const preference = readMobileUiLocalePreference(storage);
  const resolution = resolveUiLocale({ preference, preferredLanguages });
  const runtime = await createI18nRuntime({ locale: resolution.locale });
  mobileI18nRuntime = runtime;
  writeStoredUiLocalePreference(storage, resolution.preference);
  return { runtime, resolution };
}

export async function synchronizeMobileUiLocale(
  preference: unknown,
  {
    storage = mobileStorage,
    preferredLanguages = readMobilePreferredLanguages(),
  }: {
    storage?: UiLocalePreferenceStorage;
    preferredLanguages?: readonly string[];
  } = {},
): Promise<LocaleResolution> {
  const normalizedPreference = writeStoredUiLocalePreference(
    storage,
    preference,
  );
  const resolution = resolveUiLocale({
    preference: normalizedPreference,
    preferredLanguages,
  });
  if (!mobileI18nRuntime) {
    mobileI18nRuntime = await createI18nRuntime({
      locale: resolution.locale,
    });
  } else if (mobileI18nRuntime.locale !== resolution.locale) {
    await mobileI18nRuntime.changeLocale(resolution.locale);
  }
  return resolution;
}

export function getResolvedMobileUiLocale() {
  if (mobileI18nRuntime) return mobileI18nRuntime.locale;
  return resolveUiLocale({
    preference: readMobileUiLocalePreference(),
    preferredLanguages: readMobilePreferredLanguages(),
  }).locale;
}

export function getMobileI18nRuntime(): I18nRuntime {
  if (!mobileI18nRuntime) {
    throw new Error("Mobile i18n runtime has not been initialized.");
  }
  return mobileI18nRuntime;
}

export function resetMobileI18nForTests(): void {
  mobileI18nRuntime = null;
}
