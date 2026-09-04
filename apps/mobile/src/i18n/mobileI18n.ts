import { reloadAppAsync } from "expo";
import { getLocales } from "expo-localization";
import { I18nManager } from "react-native";
import {
  DEFAULT_UI_LOCALE_PREFERENCE,
  UI_LOCALE_BOOTSTRAP_STORAGE_KEY,
  createI18nRuntime,
  isUiLocalePreference,
  resolveUiLocale,
  writeStoredUiLocalePreference,
  type I18nRuntime,
  type LocaleResolution,
  type TextDirection,
  type UiLocalePreference,
  type UiLocalePreferenceStorage,
} from "@lumoralingo/i18n";

import { mobileStorage } from "../lib/mmkvStorage";

const MOBILE_SETTINGS_STORAGE_KEY = "lumoralingo-settings";

let mobileI18nRuntime: I18nRuntime | null = null;
let pendingRtlPreference: boolean | null = null;

export interface MobileLayoutDirectionManager {
  readonly isRTL: boolean;
  allowRTL(value: boolean): void;
  forceRTL(value: boolean): void;
}

interface MobileDirectionEnvironment {
  layoutDirectionManager?: MobileLayoutDirectionManager;
  reloadApp?: (reason?: string) => Promise<void>;
}

export async function applyMobileLayoutDirection(
  direction: TextDirection,
  {
    layoutDirectionManager = I18nManager,
    reloadApp = reloadAppAsync,
  }: MobileDirectionEnvironment = {},
): Promise<boolean> {
  const shouldUseRtl = direction === "rtl";
  layoutDirectionManager.allowRTL(true);
  const effectiveRtl = pendingRtlPreference ?? layoutDirectionManager.isRTL;
  if (effectiveRtl === shouldUseRtl) return false;

  pendingRtlPreference = shouldUseRtl;
  layoutDirectionManager.forceRTL(shouldUseRtl);
  try {
    await reloadApp(
      "Reloading LumoraLingo to apply the selected text direction",
    );
  } catch (error) {
    pendingRtlPreference = null;
    throw error;
  }
  return true;
}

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
  layoutDirectionManager,
  reloadApp,
}: {
  storage?: UiLocalePreferenceStorage;
  preferredLanguages?: readonly string[];
} & MobileDirectionEnvironment = {}): Promise<{
  runtime: I18nRuntime;
  resolution: LocaleResolution;
}> {
  const preference = readMobileUiLocalePreference(storage);
  const resolution = resolveUiLocale({ preference, preferredLanguages });
  const runtime = await createI18nRuntime({ locale: resolution.locale });
  mobileI18nRuntime = runtime;
  writeStoredUiLocalePreference(storage, resolution.preference);
  await applyMobileLayoutDirection(resolution.direction, {
    layoutDirectionManager,
    reloadApp,
  });
  return { runtime, resolution };
}

export async function synchronizeMobileUiLocale(
  preference: unknown,
  {
    storage = mobileStorage,
    preferredLanguages = readMobilePreferredLanguages(),
    layoutDirectionManager,
    reloadApp,
  }: {
    storage?: UiLocalePreferenceStorage;
    preferredLanguages?: readonly string[];
  } & MobileDirectionEnvironment = {},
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
  await applyMobileLayoutDirection(resolution.direction, {
    layoutDirectionManager,
    reloadApp,
  });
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
  pendingRtlPreference = null;
}
