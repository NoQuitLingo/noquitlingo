const fs = require("node:fs/promises");
const path = require("node:path");

const PALETTE = {
  background: "color.surface.canvas",
  card: "color.surface.card",
  raised: "color.surface.raised",
  foreground: "color.text.primary",
  secondary: "color.text.secondary",
  muted: "color.text.muted",
  border: "color.border.default",
  primaryBackground: "color.action.primary.bg",
  primaryForeground: "color.action.primary.fg",
  infoBackground: "color.action.info.bg",
  selectedBackground: "color.action.secondary.bg",
  error: "color.status.error.fg",
};
function encodeColor(value) {
  if (/^#[a-f0-9]{6}$/i.test(value)) return value + "ff";
  if (/^#[a-f0-9]{8}$/i.test(value)) return value;
  const match =
    /^rgba\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\)$/.exec(value);
  if (!match) throw new Error("Unsupported generated lookup palette value");
  return (
    "#" +
    match
      .slice(1)
      .map((number, i) =>
        Math.round(Number(number) * (i === 3 ? 255 : 1))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

/** Build-time projection from maintained/generated product sources. No copied
 * independent palette, translated prose, credentials or user runtime data. */
module.exports = async function writeLookupResources(projectRoot, directory) {
  const root = path.resolve(projectRoot, "../..");
  const rows = JSON.parse(
    await fs.readFile(
      path.join(root, "packages/ui-tokens/generated/docs/tokens.table.json"),
      "utf8",
    ),
  );
  const palettes = Object.fromEntries(
    ["light", "dark"].map((theme) => [
      theme,
      Object.fromEntries(
        Object.entries(PALETTE).map(([key, token]) => {
          const value = rows.find((row) => row.path === token)
            ?.rnValuesByTheme?.[theme];
          if (typeof value !== "string")
            throw new Error("Missing generated lookup theme token");
          return [key, encodeColor(value)];
        }),
      ),
    ]),
  );
  const localesRoot = path.join(root, "packages/i18n/src/locales");
  const locales = {};
  for (const entry of await fs.readdir(localesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const locale = entry.name;
    const dictionary = JSON.parse(
      await fs.readFile(
        path.join(localesRoot, locale, "dictionary.json"),
        "utf8",
      ),
    );
    const common = JSON.parse(
      await fs.readFile(path.join(localesRoot, locale, "common.json"), "utf8"),
    );
    const settings = JSON.parse(
      await fs.readFile(
        path.join(localesRoot, locale, "settings.json"),
        "utf8",
      ),
    );
    const errors = JSON.parse(
      await fs.readFile(path.join(localesRoot, locale, "errors.json"), "utf8"),
    );
    const lookup = dictionary.lookup;
    locales[locale] = {
      title: lookup.title,
      placeholder: lookup.placeholder,
      done: common.actions.close,
      submit: lookup.open,
      clear: dictionary.result.clearSearch,
      dictionary: lookup.dictionary,
      explain: lookup.explain,
      more: lookup.moreDetail,
      lookingUp: dictionary.status.lookingUp,
      analyzing: dictionary.status.analyzing,
      retry: common.actions.retry,
      noMatch: lookup.noMatch,
      noLocal: lookup.noLocal,
      unavailable: dictionary.unavailable.description,
      sourceFailed: lookup.sourceFailed,
      readFailed: dictionary.cache.readFailed,
      sourceUnavailable: dictionary.linked.sourceUnavailable,
      previous: dictionary.linked.previous,
      next: dictionary.linked.next,
      entries: dictionary.linked.entries,
      entryCount: dictionary.linked.entryCount,
      entryLimit: dictionary.linked.limit,
      sourceChanged: dictionary.linked.changed,
      displayWarning: dictionary.linked.displayWarning,
      selectionUnavailable: lookup.selectionUnavailable,
      translate: dictionary.actions.translate,
      forms: dictionary.sections.forms,
      extraExamples: dictionary.sections.extraExamples,
      showMoreCount: dictionary.actions.showMoreCount,
      showFewerExamples: dictionary.senseExamples.showFewer,
      remaining: dictionary.lists.remaining,
      listCount: dictionary.lists.count,
      frequency: dictionary.entry.frequency,
      note: dictionary.sections.note,
      phrases: dictionary.sections.phrases,
      idioms: dictionary.sections.idioms,
      collocations: dictionary.sections.collocations,
      relatedTerms: dictionary.sections.relatedTerms,
      senseCollocations: dictionary.sections.senseCollocations,
      showDetails: dictionary.actions.showDetails,
      tooLong: lookup.tooLong.replace(
        "{{limit}}",
        new Intl.NumberFormat(locale).format(2000),
      ),
      localFallback: lookup.localFallback,
      offlineFallback: lookup.offlineFallback,
      signInForExplanation: lookup.signInForExplanationNotice,
      phrasePermissionRequired: settings.aiConsent.permissionRequired,
      checkConnection: errors.connection.message,
      explainFailed: lookup.explainFailed,
      briefExplainFailed: lookup.briefExplainFailed,
      detailExplainFailed: lookup.detailExplainFailed,
    };
    if (
      Object.values(locales[locale]).some((value) => typeof value !== "string")
    )
      throw new Error("Missing localized lookup copy");
  }
  await fs.writeFile(
    path.join(directory, "lookup-defaults.json"),
    JSON.stringify({ version: 1, ...palettes, locales }),
  );
  for (const [folder, file] of [
    ["400Regular", "Inter_400Regular.ttf"],
    ["700Bold", "Inter_700Bold.ttf"],
  ]) {
    await fs.copyFile(
      path.join(root, "node_modules/@expo-google-fonts/inter", folder, file),
      path.join(directory, file),
    );
  }
  return ["lookup-defaults.json", "Inter_400Regular.ttf", "Inter_700Bold.ttf"];
};
