import { useEffect, useMemo } from "react";
import { processColor } from "react-native";
import { UI_LOCALE_NAME_MESSAGE_KEYS } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSettingsStore } from "@lumoralingo/store";
import { STANDALONE_LOOKUP_MAX_CHARACTERS } from "@lumoralingo/shared";
import { getMobileTheme, type MobileTheme } from "../../theme/mobileTheme";
import {
  startNativeLookupProjection,
  type NativeLookupPalette,
  type NativeLookupPresentation,
} from "./nativeLookupProjection";

function encodeTokenColor(color: string): string {
  const value = processColor(color);
  if (typeof value !== "number") throw new Error("Invalid native theme color");
  const argb = value >>> 0;
  return `#${((argb & 0xffffff) * 256 + (argb >>> 24)).toString(16).padStart(8, "0")}`;
}
function palette({ colors }: MobileTheme): NativeLookupPalette {
  return {
    background: encodeTokenColor(colors.surface.canvas),
    card: encodeTokenColor(colors.surface.card),
    raised: encodeTokenColor(colors.surface.raised),
    foreground: encodeTokenColor(colors.text.primary),
    secondary: encodeTokenColor(colors.text.secondary),
    muted: encodeTokenColor(colors.text.muted),
    border: encodeTokenColor(colors.border.default),
    primaryBackground: encodeTokenColor(colors.action.primaryBg),
    primaryForeground: encodeTokenColor(colors.action.primaryFg),
    infoBackground: encodeTokenColor(colors.action.infoBg),
    selectedBackground: encodeTokenColor(colors.action.secondaryBg),
    error: encodeTokenColor(colors.status.error),
  };
}

/** A single root owner, never tied to Home, Settings or an external query.
 * These are existing tokens/copy, not a parallel native-extension design system. */
export function NativeLookupProjectionHost() {
  const { locale, t, formatter } = useI18n();
  const theme = useSettingsStore((settings) => settings.theme);
  const explanationLocale = useSettingsStore(
    (settings) => settings.explanationLocale ?? "en-US",
  );
  const sourceIds = useSettingsStore(
    (settings) => settings.enabledDictionarySourceIds,
  );
  const explicitSources = useSettingsStore(
    (settings) => settings.enabledDictionarySourceSelectionExplicit,
  );
  const presentation = useMemo<NativeLookupPresentation>(
    () => ({
      version: 1,
      locale,
      explanationLocale,
      themePreference: theme,
      light: palette(getMobileTheme("light")),
      dark: palette(getMobileTheme("dark")),
      strings: {
        title: t("dictionary:lookup.title"),
        placeholder: t("dictionary:lookup.placeholder"),
        done: t("common:actions.close"),
        submit: t("dictionary:lookup.open"),
        clear: t("dictionary:result.clearSearch"),
        dictionary: t("dictionary:lookup.dictionary"),
        explain: t("dictionary:lookup.explain"),
        more:
          explanationLocale === "en-US"
            ? t("dictionary:lookup.moreDetail")
            : t("dictionary:lookup.explainIn", {
                language: t(UI_LOCALE_NAME_MESSAGE_KEYS[explanationLocale]),
              }),
        lookingUp: t("dictionary:status.lookingUp"),
        analyzing: t("dictionary:status.analyzing"),
        retry: t("common:actions.retry"),
        noMatch: t("dictionary:lookup.noMatch"),
        noLocal: t("dictionary:lookup.noLocal"),
        unavailable: t("dictionary:unavailable.description"),
        sourceFailed: t("dictionary:lookup.sourceFailed"),
        readFailed: t("dictionary:cache.readFailed"),
        sourceUnavailable: t("dictionary:linked.sourceUnavailable"),
        previous: t("dictionary:linked.previous"),
        next: t("dictionary:linked.next"),
        entries: t("dictionary:linked.entries"),
        entryCount: t("dictionary:linked.entryCount", {
          countLabel: "{{countLabel}}",
        }),
        entryLimit: t("dictionary:linked.limit"),
        sourceChanged: t("dictionary:linked.changed"),
        displayWarning: t("dictionary:linked.displayWarning"),
        selectionUnavailable: t("dictionary:lookup.selectionUnavailable"),
        empty: t("dictionary:lookup.empty"),
        tooLong: t("dictionary:lookup.tooLong", {
          limit: formatter.formatNumber(STANDALONE_LOOKUP_MAX_CHARACTERS),
        }),
        localFallback: t("dictionary:lookup.localFallback"),
        offlineFallback: t("dictionary:lookup.offlineFallback"),
        // Older installed extensions share this projection with updated JS.
        explainFailed: t("dictionary:lookup.explainFailed"),
        briefExplainFailed: t("dictionary:lookup.briefExplainFailed"),
        detailExplainFailed: t("dictionary:lookup.detailExplainFailed"),
      },
    }),
    [locale, explanationLocale, theme, t, formatter],
  );
  useEffect(
    () => startNativeLookupProjection(presentation),
    [presentation, sourceIds, explicitSources],
  );
  return null;
}
