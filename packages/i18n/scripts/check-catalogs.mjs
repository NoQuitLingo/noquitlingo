import {
  containsHtml,
  flattenCatalog,
  listLocaleNames,
  placeholders,
  pluralVariant,
  readLocale,
  sameSet,
  semanticKey,
  setDifference,
  sourceLocale,
} from "./catalog-utils.mjs";

const errors = [];
const locales = await listLocaleNames();
if (!locales.includes(sourceLocale)) {
  errors.push(`Missing source locale directory: ${sourceLocale}`);
}

const catalogs = new Map();
for (const locale of locales) {
  catalogs.set(locale, await readLocale(locale));
}

const sourceCatalog = catalogs.get(sourceLocale) ?? new Map();
const sourceNamespaces = new Set(sourceCatalog.keys());

function validateLeaf(locale, qualifiedKey, value) {
  if (!value.trim()) errors.push(`${locale}:${qualifiedKey} is empty`);
  if (containsHtml(value)) {
    errors.push(
      `${locale}:${qualifiedKey} contains HTML; use controlled rich-text slots instead`,
    );
  }
}

function groupEntries(entries) {
  const groups = new Map();
  for (const [key, value] of entries) {
    const base = semanticKey(key);
    const group = groups.get(base) ?? new Map();
    const variant = pluralVariant(key);
    group.set(
      variant
        ? `${variant.ordinal ? "ordinal:" : "cardinal:"}${variant.category}`
        : "plain",
      {
        key,
        value,
      },
    );
    groups.set(base, group);
  }
  return groups;
}

for (const [locale, localeCatalog] of catalogs) {
  const localeNamespaces = new Set(localeCatalog.keys());
  for (const missing of setDifference(sourceNamespaces, localeNamespaces)) {
    errors.push(`${locale} is missing namespace ${missing}`);
  }
  for (const extra of setDifference(localeNamespaces, sourceNamespaces)) {
    errors.push(`${locale} has unexpected namespace ${extra}`);
  }

  for (const namespace of sourceNamespaces) {
    const sourceEntries = flattenCatalog(sourceCatalog.get(namespace));
    const targetEntries = flattenCatalog(localeCatalog.get(namespace) ?? {});
    for (const [key, value] of targetEntries) {
      validateLeaf(locale, `${namespace}:${key}`, value);
    }

    const sourceGroups = groupEntries(sourceEntries);
    const targetGroups = groupEntries(targetEntries);
    const sourceKeys = new Set(sourceGroups.keys());
    const targetKeys = new Set(targetGroups.keys());

    for (const missing of setDifference(sourceKeys, targetKeys)) {
      errors.push(`${locale} is missing message ${namespace}:${missing}`);
    }
    for (const extra of setDifference(targetKeys, sourceKeys)) {
      errors.push(`${locale} has unexpected message ${namespace}:${extra}`);
    }

    for (const base of sourceKeys) {
      const sourceGroup = sourceGroups.get(base);
      const targetGroup = targetGroups.get(base);
      if (!targetGroup) continue;
      const sourceIsPlural = [...sourceGroup.keys()].some(
        (key) => key !== "plain",
      );
      const targetIsPlural = [...targetGroup.keys()].some(
        (key) => key !== "plain",
      );
      if (sourceIsPlural !== targetIsPlural) {
        errors.push(`${locale}:${namespace}:${base} changes plural shape`);
        continue;
      }

      if (!sourceIsPlural) {
        const sourceMessage = sourceGroup.get("plain")?.value ?? "";
        const targetMessage = targetGroup.get("plain")?.value ?? "";
        if (
          !sameSet(placeholders(sourceMessage), placeholders(targetMessage))
        ) {
          errors.push(
            `${locale}:${namespace}:${base} has different placeholders`,
          );
        }
        continue;
      }

      const cardinalCategories = new Intl.PluralRules(locale).resolvedOptions()
        .pluralCategories;
      for (const category of cardinalCategories) {
        if (!targetGroup.has(`cardinal:${category}`)) {
          errors.push(
            `${locale}:${namespace}:${base} is missing plural category ${category}`,
          );
        }
      }

      const sourceFallback =
        sourceGroup.get("cardinal:other")?.value ??
        sourceGroup.values().next().value?.value ??
        "";
      for (const [variant, targetEntry] of targetGroup) {
        if (variant === "plain") continue;
        const sourceMessage = sourceGroup.get(variant)?.value ?? sourceFallback;
        if (
          !sameSet(placeholders(sourceMessage), placeholders(targetEntry.value))
        ) {
          errors.push(
            `${locale}:${namespace}:${targetEntry.key} has different placeholders`,
          );
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`i18n catalog validation failed (${errors.length}):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(
    `i18n catalogs valid: ${locales.length} locales, ${sourceNamespaces.size} namespaces`,
  );
}
