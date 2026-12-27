import { resolveCapability } from "@noquitlingo/language-core";
import { onlineManager } from "@tanstack/react-query";
import type { LookupPronunciationSource } from "../preferences/syncedPreferences";
import { isNanoVoice, NANO_LANGUAGE } from "./nano/catalog";

/** Lookup has an English voice catalog, not a generic UI/explanation locale.
 * The server checks the actual preset/worker and authorization at dispatch.
 * Check connectivity at play time; reconnecting must not replay a selection. */
export function lookupPronunciationCapability(
  learningLanguage: string | null,
  source: LookupPronunciationSource,
  voice: string,
) {
  const speechLocale =
    source === "client"
      ? learningLanguage === NANO_LANGUAGE && isNanoVoice(voice)
        ? NANO_LANGUAGE
        : null
      : learningLanguage === "en"
        ? "en"
        : null;
  return {
    speechLocale,
    ...resolveCapability("speech", {
      learningLanguage,
      resources: speechLocale ? ["voice"] : [],
      networkRequired: source === "server",
      online: onlineManager.isOnline(),
    }),
  };
}
