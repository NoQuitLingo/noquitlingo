import {
  createI18nRuntime,
  resolveUiLocale,
  type I18nRuntime,
  type LocaleResolution,
  type MessageKey,
  type MessageValues,
  type UiLocalePreference,
} from "@lumoralingo/i18n";

let desktopI18nRuntime: I18nRuntime | null = null;
let desktopLocaleResolution: LocaleResolution | null = null;

export async function initializeDesktopI18n({
  preference,
  preferredLanguages,
}: {
  preference: unknown;
  preferredLanguages: readonly string[];
}): Promise<LocaleResolution> {
  const resolution = resolveUiLocale({ preference, preferredLanguages });
  desktopI18nRuntime = await createI18nRuntime({ locale: resolution.locale });
  desktopLocaleResolution = resolution;
  return resolution;
}

export async function synchronizeDesktopI18n({
  preference,
  preferredLanguages,
}: {
  preference: unknown;
  preferredLanguages: readonly string[];
}): Promise<LocaleResolution> {
  const resolution = resolveUiLocale({ preference, preferredLanguages });
  if (!desktopI18nRuntime) {
    desktopI18nRuntime = await createI18nRuntime({
      locale: resolution.locale,
    });
  } else if (desktopI18nRuntime.locale !== resolution.locale) {
    await desktopI18nRuntime.changeLocale(resolution.locale);
  }
  desktopLocaleResolution = resolution;
  return resolution;
}

export function getDesktopLocaleResolution(): LocaleResolution {
  if (!desktopLocaleResolution) {
    throw new Error("Desktop i18n runtime has not been initialized.");
  }
  return desktopLocaleResolution;
}

export function getDesktopI18nRuntime(): I18nRuntime {
  if (!desktopI18nRuntime) {
    throw new Error("Desktop i18n runtime has not been initialized.");
  }
  return desktopI18nRuntime;
}

export function translateDesktopMessage(
  id: MessageKey,
  values?: MessageValues,
): string {
  return getDesktopI18nRuntime().t(id, values);
}

export type DesktopUiLocalePreference = UiLocalePreference;
