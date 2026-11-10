import type { SupportedUiLocale } from "@lumoralingo/i18n";

// Non-iOS builds must not import the unlinked native recognition module.
export async function getIosDictationLanguages(): Promise<SupportedUiLocale[]> {
  return [];
}
