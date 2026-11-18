import {
  SUPPORTED_UI_LOCALES,
  type SupportedUiLocale,
} from "@lumoralingo/i18n";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";

import { resolveIosDictationLocale } from "./iosDictationLocale";

export async function getIosDictationLanguages(): Promise<SupportedUiLocale[]> {
  const { locales } = await ExpoSpeechRecognitionModule.getSupportedLocales({});
  return SUPPORTED_UI_LOCALES.filter(
    (locale) => resolveIosDictationLocale(locale, locales) !== null,
  );
}
