import type { Resource } from "i18next";

import { bundledResources } from "../catalogs";
import type { PseudoLocale } from "../core/locale";

const ACCENT_MAP: Readonly<Record<string, string>> = {
  A: "Å",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "Ë",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ħ",
  I: "Ï",
  J: "Ĵ",
  K: "Ķ",
  L: "Ŀ",
  M: "Ḿ",
  N: "Ñ",
  O: "Ø",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ţ",
  U: "Û",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ÿ",
  Z: "Ž",
  a: "å",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "ë",
  f: "ƒ",
  g: "ĝ",
  h: "ħ",
  i: "ï",
  j: "ĵ",
  k: "ķ",
  l: "ŀ",
  m: "ḿ",
  n: "ñ",
  o: "ø",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "û",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ÿ",
  z: "ž",
};

const protectedTokenPattern = /{{[^}]+}}/g;

function transformVisibleText(value: string): string {
  return [...value]
    .map((character) => ACCENT_MAP[character] ?? character)
    .join("");
}

export function pseudolocalizeMessage(
  value: string,
  locale: PseudoLocale,
): string {
  const tokens: string[] = [];
  const protectedValue = value.replace(protectedTokenPattern, (token) => {
    tokens.push(token);
    return `\u0000${tokens.length - 1}\u0000`;
  });

  let transformed = transformVisibleText(protectedValue);
  transformed = transformed.replace(
    /\u0000(\d+)\u0000/g,
    (_, index) => tokens[Number(index)] ?? "",
  );

  if (locale === "ar-XB") {
    return `\u2067⟦${transformed}⟧\u2069`;
  }

  const expansion = " !".repeat(Math.max(2, Math.ceil(value.length * 0.15)));
  return `［${transformed}${expansion}］`;
}

function transformCatalog(value: unknown, locale: PseudoLocale): unknown {
  if (typeof value === "string") return pseudolocalizeMessage(value, locale);
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      transformCatalog(child, locale),
    ]),
  );
}

export function createPseudoResources(locale: PseudoLocale): Resource {
  return {
    [locale]: transformCatalog(bundledResources["en-US"], locale),
    "en-US": bundledResources["en-US"],
  } as Resource;
}
