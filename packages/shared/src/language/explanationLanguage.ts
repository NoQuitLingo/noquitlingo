import {
  DEFAULT_UI_LOCALE,
  SUPPORTED_UI_LOCALES,
  isSupportedUiLocale,
  type SupportedUiLocale,
} from "@noquitlingo/i18n";

/**
 * Locale used for support-language teaching content. It is intentionally
 * independent from the product UI locale and from the language being learned.
 */
export type ExplanationLocale = SupportedUiLocale;

export const SUPPORTED_EXPLANATION_LOCALES = SUPPORTED_UI_LOCALES;
export const DEFAULT_EXPLANATION_LOCALE: ExplanationLocale = DEFAULT_UI_LOCALE;

export type FeedbackMode = "target" | "explanation" | "bilingual";

export const DEFAULT_FEEDBACK_MODE: FeedbackMode = "bilingual";

export function isExplanationLocale(
  value: unknown,
): value is ExplanationLocale {
  return isSupportedUiLocale(value);
}

export function normalizeExplanationLocale(
  value: unknown,
  fallback: ExplanationLocale = DEFAULT_EXPLANATION_LOCALE,
): ExplanationLocale {
  return isExplanationLocale(value) ? value : fallback;
}

export function isFeedbackMode(value: unknown): value is FeedbackMode {
  return ["target", "explanation", "bilingual"].includes(String(value));
}
