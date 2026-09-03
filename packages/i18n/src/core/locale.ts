export const SUPPORTED_UI_LOCALES = ["en-US", "zh-CN"] as const;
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

export interface UiLocaleDescriptor {
  locale: SupportedUiLocale;
  direction: TextDirection;
  language: "en" | "zh";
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
};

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

/**
 * Maps one external BCP 47 language tag to a locale with a complete product
 * catalog. Traditional Chinese is deliberately not mapped to Simplified
 * Chinese; it remains unsupported until a reviewed zh-TW catalog exists.
 */
export function matchSupportedUiLocale(
  languageTag: unknown,
): SupportedUiLocale | null {
  const canonical = canonicalizeLanguageTag(languageTag);
  if (!canonical) return null;
  if (isSupportedUiLocale(canonical)) return canonical;

  const normalized = canonical.toLowerCase();
  const [language] = normalized.split("-");
  if (language === "en") return "en-US";
  if (language !== "zh") return null;

  const subtags = new Set(normalized.split("-").slice(1));
  if (
    subtags.has("hant") ||
    subtags.has("tw") ||
    subtags.has("hk") ||
    subtags.has("mo")
  ) {
    return null;
  }

  return "zh-CN";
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
