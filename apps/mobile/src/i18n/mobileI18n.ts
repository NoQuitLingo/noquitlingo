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
export const MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY =
  "lumoralingo-mobile-layout-direction-restart-v1";

export class MobileLayoutDirectionRestartError extends Error {
  readonly code = "MOBILE_LAYOUT_DIRECTION_RESTART_NOT_APPLIED";

  constructor(readonly direction: TextDirection) {
    super(
      `Native layout direction did not apply the requested ${direction} restart.`,
    );
    this.name = "MobileLayoutDirectionRestartError";
  }
}

let mobileI18nRuntime: I18nRuntime | null = null;
let pendingRtlPreference: boolean | null = null;

export interface MobileLayoutDirectionManager {
  readonly isRTL: boolean;
  allowRTL(value: boolean): void;
  forceRTL(value: boolean): void;
}

interface MobileDirectionEnvironment {
  storage?: UiLocalePreferenceStorage;
  layoutDirectionManager?: MobileLayoutDirectionManager;
  reloadApp?: (reason?: string) => Promise<void>;
}

export async function applyMobileLayoutDirection(
  direction: TextDirection,
  {
    storage = mobileStorage,
    layoutDirectionManager = I18nManager,
    reloadApp = reloadAppAsync,
  }: MobileDirectionEnvironment = {},
): Promise<boolean> {
  const shouldUseRtl = direction === "rtl";
  // forceRTL(false) alone still allows the system's Arabic locale to select RTL.
  // Pin both flags, even on matching launches, so explicit UI and system locales
  // remain independent. Expo Localization must not overwrite these native flags.
  layoutDirectionManager.allowRTL(shouldUseRtl);
  layoutDirectionManager.forceRTL(shouldUseRtl);

  if (pendingRtlPreference !== null) {
    // The same runtime can synchronize more than once before teardown. Keep the
    // latest target, but never enqueue another ReactHost reload during that one.
    pendingRtlPreference = shouldUseRtl;
    storage.setItem(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY, direction);
    return false;
  }
  if (layoutDirectionManager.isRTL === shouldUseRtl) {
    storage.removeItem(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY);
    return false;
  }

  // I18nManager.isRTL is a JS-runtime snapshot. An in-memory guard disappears on
  // reload; acknowledge success only when the next runtime actually matches.
  if (
    storage.getItem(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY) === direction
  ) {
    throw new MobileLayoutDirectionRestartError(direction);
  }
  storage.setItem(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY, direction);
  pendingRtlPreference = shouldUseRtl;
  try {
    await reloadApp(
      "Reloading NoQuitLingo to apply the selected text direction",
    );
  } catch (error) {
    pendingRtlPreference = null;
    storage.removeItem(MOBILE_LAYOUT_DIRECTION_RESTART_STORAGE_KEY);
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
    storage,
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
    isCurrent = () => true,
  }: {
    storage?: UiLocalePreferenceStorage;
    preferredLanguages?: readonly string[];
    isCurrent?: () => boolean;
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
  } else {
    // A matching current locale can still have an older, different catalog
    // loading. Invoke the runtime's request fence even for this apparent no-op.
    await mobileI18nRuntime.changeLocale(resolution.locale);
  }
  if (isCurrent())
    await applyMobileLayoutDirection(resolution.direction, {
      storage,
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
