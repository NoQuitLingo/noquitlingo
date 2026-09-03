import { MESSAGE_NAMESPACES } from "../catalogs";
import { createInternalI18nRuntime, type I18nRuntime } from "../core/runtime";
import {
  PSEUDO_LOCALES,
  type PseudoLocale,
  type SupportedUiLocale,
} from "../core/locale";
import { createPseudoResources } from "./pseudolocale";

export * from "./pseudolocale";

export async function createTestI18nRuntime(
  locale: SupportedUiLocale | PseudoLocale = "en-US",
): Promise<I18nRuntime> {
  if (!PSEUDO_LOCALES.includes(locale as PseudoLocale)) {
    return createInternalI18nRuntime({ locale });
  }

  return createInternalI18nRuntime({
    locale,
    resources: createPseudoResources(locale as PseudoLocale),
    supportedLocales: [locale, "en-US"],
    fallbackLocale: "en-US",
  });
}

export const TEST_MESSAGE_NAMESPACES = MESSAGE_NAMESPACES;
