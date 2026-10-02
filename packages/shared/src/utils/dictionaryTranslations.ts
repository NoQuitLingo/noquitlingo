export interface DictionaryTranslation {
  text: string;
  language: string;
}

/** Select only the requested locale, its script, or its unqualified language.
 * A missing translation leaves the caller's original text untouched. */
export function selectDictionaryTranslations(
  values: unknown,
  explanationLocale = "en-US",
): string[] {
  if (!Array.isArray(values)) return [];
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(explanationLocale))
    return [];
  const parts = explanationLocale.split("-");
  const base = parts[0].toLowerCase();
  const region = parts
    .find((part) => /^[A-Z]{2}$/i.test(part) && part !== parts[0])
    ?.toUpperCase();
  const explicitScript = parts.find((part) => /^[A-Z]{4}$/i.test(part));
  const chineseScript =
    base === "zh"
      ? ["TW", "HK", "MO"].includes(region || "")
        ? "Hant"
        : ["CN", "SG"].includes(region || "")
          ? "Hans"
          : undefined
      : undefined;
  const script = explicitScript || chineseScript;
  const candidates = [explanationLocale];
  if (script) candidates.push(`${base}-${script}`);
  candidates.push(base);
  for (const language of [...new Set(candidates)]) {
    const selected = values.flatMap((value) => {
      if (
        !value ||
        typeof value.text !== "string" ||
        typeof value.language !== "string" ||
        value.language.toLowerCase() !== language.toLowerCase()
      )
        return [];
      const text = value.text.trim();
      return text ? [text] : [];
    });
    if (selected.length) return [...new Set(selected)];
  }
  return [];
}
