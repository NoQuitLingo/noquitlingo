import {
  DEFAULT_UI_LOCALE,
  isSupportedUiLocale,
  type RuntimeLocale,
  type SupportedUiLocale,
} from "@lumoralingo/i18n";

import bundledReleases from "./releases.json";

type Client = "android" | "ios" | "web" | "desktop";
type AuthoredRelease = {
  id: string;
  versions: Partial<Record<Client, string>>;
  highlights: Record<SupportedUiLocale, readonly string[]>;
};

const releases: readonly AuthoredRelease[] = bundledReleases;

export function readReleaseNotes(client: Client, locale: RuntimeLocale) {
  const language = isSupportedUiLocale(locale) ? locale : DEFAULT_UI_LOCALE;
  return releases.flatMap(({ id, versions, highlights }) => {
    const version = versions[client];
    return version ? [{ id, version, highlights: highlights[language] }] : [];
  });
}
