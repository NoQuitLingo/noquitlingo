// Product locale names are not always recognizer locales (notably es-419).
// Preserve Chinese script/region rather than matching all Chinese speech.
const recognitionLocaleAliases: Readonly<Record<string, readonly string[]>> = {
  "es-419": ["es-MX", "es-US", "es-CO", "es-CL", "es-AR"],
  "zh-CN": ["zh-Hans-CN", "zh-Hans"],
  "zh-TW": ["zh-Hant-TW", "zh-Hant"],
};

const normalizeLocale = (locale: string) =>
  locale.replace(/_/g, "-").toLowerCase();

export function resolveIosDictationLocale(
  requestedLocale: string,
  supportedLocales: readonly string[],
): string | null {
  const candidates = [
    requestedLocale,
    ...(recognitionLocaleAliases[requestedLocale] ?? []),
  ];
  for (const candidate of candidates) {
    const match = supportedLocales.find(
      (supported) => normalizeLocale(supported) === normalizeLocale(candidate),
    );
    if (match) return match.replace(/_/g, "-");
  }
  return null;
}
