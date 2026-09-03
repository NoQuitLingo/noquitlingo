import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const localesRoot = path.join(packageRoot, "src", "locales");
export const sourceLocale = "en-US";

const pluralSuffixPattern = /_(zero|one|two|few|many|other)(_ordinal)?$/;
const placeholderPattern = /{{\s*([A-Za-z_][\w.-]*)(?:\s*,[^}]*)?}}/g;
const htmlPattern = /<\/?[A-Za-z][^>]*>/;

export async function listLocaleNames() {
  return (await readdir(localesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export async function readLocale(locale) {
  const localeRoot = path.join(localesRoot, locale);
  const files = (await readdir(localeRoot))
    .filter((file) => file.endsWith(".json"))
    .sort();
  const namespaces = new Map();

  for (const file of files) {
    const namespace = file.slice(0, -".json".length);
    const raw = await readFile(path.join(localeRoot, file), "utf8");
    namespaces.set(namespace, JSON.parse(raw));
  }

  return namespaces;
}

export function flattenCatalog(value, prefix = "", output = new Map()) {
  if (typeof value === "string") {
    output.set(prefix, value);
    return output;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(
      `Catalog leaf ${prefix || "<root>"} must be a string, received ${typeof value}`,
    );
  }

  for (const [key, child] of Object.entries(value)) {
    if (!key.trim() || key.includes(":")) {
      throw new TypeError(
        `Invalid catalog key segment: ${JSON.stringify(key)}`,
      );
    }
    flattenCatalog(child, prefix ? `${prefix}.${key}` : key, output);
  }
  return output;
}

export function semanticKey(key) {
  return key.replace(pluralSuffixPattern, "");
}

export function pluralVariant(key) {
  const match = pluralSuffixPattern.exec(key);
  if (!match) return null;
  return {
    category: match[1],
    ordinal: Boolean(match[2]),
  };
}

export function placeholders(message) {
  return new Set(
    [...message.matchAll(placeholderPattern)].map((match) => match[1]),
  );
}

export function containsHtml(message) {
  return htmlPattern.test(message);
}

export function setDifference(left, right) {
  return [...left].filter((value) => !right.has(value)).sort();
}

export function sameSet(left, right) {
  return (
    left.size === right.size && [...left].every((value) => right.has(value))
  );
}
