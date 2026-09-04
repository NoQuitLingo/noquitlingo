export const SUPPORTED_UI_LOCALES = [
  "en-US",
  "zh-CN",
  "zh-TW",
  "ja-JP",
  "ko-KR",
  "es-419",
  "pt-BR",
  "fr-FR",
  "de-DE",
  "ru-RU",
  "ar-SA",
  "hi-IN",
  "id-ID",
  "vi-VN",
  "th-TH",
] as const;
export const UI_LOCALE_PREFERENCES = [
  "system",
  ...SUPPORTED_UI_LOCALES,
] as const;
export const PSEUDO_LOCALES = ["en-XA", "ar-XB"] as const;

export type SupportedUiLocale = (typeof SUPPORTED_UI_LOCALES)[number];
export type UiLocalePreference = (typeof UI_LOCALE_PREFERENCES)[number];
export type PseudoLocale = (typeof PSEUDO_LOCALES)[number];
export type RuntimeLocale = SupportedUiLocale | PseudoLocale;
export type TextDirection = "ltr" | "rtl";

export type SupportedUiLanguage =
  | "en"
  | "zh"
  | "ja"
  | "ko"
  | "es"
  | "pt"
  | "fr"
  | "de"
  | "ru"
  | "ar"
  | "hi"
  | "id"
  | "vi"
  | "th";

export interface UiLocaleDescriptor {
  locale: SupportedUiLocale;
  direction: TextDirection;
  language: SupportedUiLanguage;
}

export interface LocaleResolution {
  preference: UiLocalePreference;
  locale: SupportedUiLocale;
  direction: TextDirection;
}

export const DEFAULT_UI_LOCALE: SupportedUiLocale = "en-US";
export const DEFAULT_UI_LOCALE_PREFERENCE: UiLocalePreference = "system";

export const UI_LOCALE_DESCRIPTORS: Readonly<
  Record<SupportedUiLocale, UiLocaleDescriptor>
> = {
  "en-US": { locale: "en-US", direction: "ltr", language: "en" },
  "zh-CN": { locale: "zh-CN", direction: "ltr", language: "zh" },
  "zh-TW": { locale: "zh-TW", direction: "ltr", language: "zh" },
  "ja-JP": { locale: "ja-JP", direction: "ltr", language: "ja" },
  "ko-KR": { locale: "ko-KR", direction: "ltr", language: "ko" },
  "es-419": { locale: "es-419", direction: "ltr", language: "es" },
  "pt-BR": { locale: "pt-BR", direction: "ltr", language: "pt" },
  "fr-FR": { locale: "fr-FR", direction: "ltr", language: "fr" },
  "de-DE": { locale: "de-DE", direction: "ltr", language: "de" },
  "ru-RU": { locale: "ru-RU", direction: "ltr", language: "ru" },
  "ar-SA": { locale: "ar-SA", direction: "rtl", language: "ar" },
  "hi-IN": { locale: "hi-IN", direction: "ltr", language: "hi" },
  "id-ID": { locale: "id-ID", direction: "ltr", language: "id" },
  "vi-VN": { locale: "vi-VN", direction: "ltr", language: "vi" },
  "th-TH": { locale: "th-TH", direction: "ltr", language: "th" },
};

export const UI_LOCALE_NAME_MESSAGE_KEYS = {
  "en-US": "settings:language.options.enUS",
  "zh-CN": "settings:language.options.zhCN",
  "zh-TW": "settings:language.options.zhTW",
  "ja-JP": "settings:language.options.jaJP",
  "ko-KR": "settings:language.options.koKR",
  "es-419": "settings:language.options.es419",
  "pt-BR": "settings:language.options.ptBR",
  "fr-FR": "settings:language.options.frFR",
  "de-DE": "settings:language.options.deDE",
  "ru-RU": "settings:language.options.ruRU",
  "ar-SA": "settings:language.options.arSA",
  "hi-IN": "settings:language.options.hiIN",
  "id-ID": "settings:language.options.idID",
  "vi-VN": "settings:language.options.viVN",
  "th-TH": "settings:language.options.thTH",
} as const satisfies Record<SupportedUiLocale, string>;

export function isSupportedUiLocale(
  value: unknown,
): value is SupportedUiLocale {
  return (
    typeof value === "string" &&
    SUPPORTED_UI_LOCALES.includes(value as SupportedUiLocale)
  );
}

export function isUiLocalePreference(
  value: unknown,
): value is UiLocalePreference {
  return (
    typeof value === "string" &&
    UI_LOCALE_PREFERENCES.includes(value as UiLocalePreference)
  );
}

export function isPseudoLocale(value: unknown): value is PseudoLocale {
  return (
    typeof value === "string" && PSEUDO_LOCALES.includes(value as PseudoLocale)
  );
}

export function normalizeUiLocalePreference(
  value: unknown,
  fallback: UiLocalePreference = DEFAULT_UI_LOCALE_PREFERENCE,
): UiLocalePreference {
  return isUiLocalePreference(value) ? value : fallback;
}

function canonicalizeLanguageTag(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim().replaceAll("_", "-");
  if (!candidate) return null;

  try {
    return Intl.getCanonicalLocales(candidate)[0] ?? null;
  } catch {
    return null;
  }
}

/** Maps one external BCP 47 language tag to a complete product catalog. */
export function matchSupportedUiLocale(
  languageTag: unknown,
): SupportedUiLocale | null {
  const canonical = canonicalizeLanguageTag(languageTag);
  if (!canonical) return null;
  if (isSupportedUiLocale(canonical)) return canonical;

  const normalized = canonical.toLowerCase();
  const [language] = normalized.split("-");
  if (language === "zh") {
    const subtags = new Set(normalized.split("-").slice(1));
    if (subtags.has("hant")) return "zh-TW";
    if (subtags.has("hans")) return "zh-CN";
    if (subtags.has("tw") || subtags.has("hk") || subtags.has("mo")) {
      return "zh-TW";
    }
    return "zh-CN";
  }

  const localeByLanguage: Partial<
    Record<SupportedUiLanguage, SupportedUiLocale>
  > = {
    en: "en-US",
    ja: "ja-JP",
    ko: "ko-KR",
    es: "es-419",
    pt: "pt-BR",
    fr: "fr-FR",
    de: "de-DE",
    ru: "ru-RU",
    ar: "ar-SA",
    hi: "hi-IN",
    id: "id-ID",
    vi: "vi-VN",
    th: "th-TH",
  };
  return localeByLanguage[language as SupportedUiLanguage] ?? null;
}

export function resolvePreferredUiLocale(
  preferredLanguages: readonly unknown[],
  fallback: SupportedUiLocale = DEFAULT_UI_LOCALE,
): SupportedUiLocale {
  for (const candidate of preferredLanguages) {
    const locale = matchSupportedUiLocale(candidate);
    if (locale) return locale;
  }
  return fallback;
}

export function getTextDirection(locale: RuntimeLocale): TextDirection {
  if (locale === "ar-XB") return "rtl";
  if (isPseudoLocale(locale)) return "ltr";
  return UI_LOCALE_DESCRIPTORS[locale].direction;
}

export function resolveUiLocale({
  preference,
  preferredLanguages,
  fallback = DEFAULT_UI_LOCALE,
}: {
  preference: unknown;
  preferredLanguages: readonly unknown[];
  fallback?: SupportedUiLocale;
}): LocaleResolution {
  const normalizedPreference = normalizeUiLocalePreference(preference);
  const locale =
    normalizedPreference === "system"
      ? resolvePreferredUiLocale(preferredLanguages, fallback)
      : normalizedPreference;

  return {
    preference: normalizedPreference,
    locale,
    direction: getTextDirection(locale),
  };
}

/** Resolves the one-time default for the independently persisted support language. */
export function resolveInitialExplanationLocale(
  preferredLanguages: readonly unknown[],
  fallback: SupportedUiLocale = DEFAULT_UI_LOCALE,
): SupportedUiLocale {
  return resolvePreferredUiLocale(preferredLanguages, fallback);
}
