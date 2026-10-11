import { LOCAL_DICTIONARY_LIMITS } from "../types";
import { decodeDictionaryInlineAsset } from "./inline";
import { dictionaryMediaInfo } from "./media";

export const PRESENTATION_POLICY_VERSION = "linked-html-3";
export const PRESENTATION_LIMITS = Object.freeze({
  nodes: 20_000,
  depth: 64,
  attributes: 24,
  assets: 128,
  links: 128,
  // Real Oxford 9's 116 KiB stylesheet contains ~22k AST nodes. Keep both
  // the 256 KiB byte ceiling and a finite node/token/depth ceiling.
  cssNodes: 32_000,
  cssImports: 16,
  cssDepth: 4,
  cssBytes: LOCAL_DICTIONARY_LIMITS.cssBytes,
});
export class PresentationPolicyError extends Error {
  constructor(
    public readonly code:
      "invalid-request" | "limit-exceeded" | "source-changed",
  ) {
    super(code);
  }
}
export type ResolvedDictionaryTheme = {
  background: string;
  foreground: string;
  link: string;
  border: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  colorScheme: "light" | "dark";
};
export type DictionaryAsset = { id: string; path: string; data?: string };
export type DictionaryLink = { id: string } & (
  | { kind: "entry"; word: string }
  | { kind: "audio"; assetId: string }
  | { kind: "external"; url: string }
);
export type PreparedDictionaryDocument = {
  version: typeof PRESENTATION_POLICY_VERSION;
  html: string;
  css: string;
  assets: DictionaryAsset[];
  links: DictionaryLink[];
  warnings: string[];
};
export type DictionaryPresentationSession = {
  presentationId: string;
  capability: string;
  assetBase: string;
};
export const safeId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

/** Canonical names are decoded logical MDD paths, never URLs/OS locators.
 * Do not decode these again at a host boundary (literal %/#/? are legal names). */
export function canonicalDictionaryLogicalPath(
  input: string,
  base = "",
): string | undefined {
  if (!input || input.length > 4096 || /[\u0000-\u001f\u007f:]/.test(input))
    return undefined;
  input = input.replace(/\\/g, "/");
  if (input.startsWith("//")) return undefined;
  const parts = input.startsWith("/")
    ? []
    : base.split("/").slice(0, -1).filter(Boolean);
  for (const part of input.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(part);
  }
  const path = parts.join("/");
  return path && path.length <= 1024 ? path : undefined;
}
/** Strip URL query/fragment before decoding exactly once. */
export function resolveDictionaryLogicalPath(
  raw: string,
  base = "",
): string | undefined {
  if (!raw || raw.length > 4096 || /[\u0000-\u001f\u007f]/.test(raw))
    return undefined;
  try {
    return canonicalDictionaryLogicalPath(
      decodeURIComponent(raw.trim().split(/[?#]/, 1)[0]),
      base,
    );
  } catch {
    return undefined;
  }
}
export function safeExternalLink(raw: string): string | undefined {
  if (raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw)) return undefined;
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) &&
      url.hostname &&
      !url.username &&
      !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
export const fragmentId = (value: string) =>
  "ld-content-" +
  Array.from(value, (character) => character.codePointAt(0)!.toString(16)).join(
    "-",
  );
export function validateResolvedDictionaryTheme(
  theme: ResolvedDictionaryTheme,
) {
  if (
    !theme ||
    Object.keys(theme).sort().join() !==
      [
        "background",
        "foreground",
        "link",
        "border",
        "fontFamily",
        "fontSize",
        "lineHeight",
        "colorScheme",
      ]
        .sort()
        .join()
  )
    throw new PresentationPolicyError("invalid-request");
  for (const color of [
    theme.background,
    theme.foreground,
    theme.link,
    theme.border,
  ]) {
    if (
      typeof color !== "string" ||
      color.length > 100 ||
      !/^(#[0-9a-fA-F]{3,8}|rgba?\([0-9., %]+\)|hsla?\([0-9., %deg]+\))$/.test(
        color,
      )
    )
      throw new PresentationPolicyError("invalid-request");
  }
  if (
    typeof theme.fontFamily !== "string" ||
    !/^[a-zA-Z0-9 ,'"-]{1,200}$/.test(theme.fontFamily) ||
    !Number.isFinite(theme.fontSize) ||
    theme.fontSize < 12 ||
    theme.fontSize > 24 ||
    !Number.isFinite(theme.lineHeight) ||
    theme.lineHeight < 1 ||
    theme.lineHeight > 2.5 ||
    !["light", "dark"].includes(theme.colorScheme)
  )
    throw new PresentationPolicyError("invalid-request");
}
export function dictionaryThemeCss(
  theme: ResolvedDictionaryTheme,
  preserveColors = false,
) {
  validateResolvedDictionaryTheme(theme);
  const palette = preserveColors
    ? ""
    : "--ld-source-foreground:var(--ld-fg);--ld-source-background:transparent;";
  return `:root{color-scheme:${theme.colorScheme};--ld-bg:${theme.background};--ld-fg:${theme.foreground};--ld-link:${theme.link};--ld-border:${theme.border};${palette}}html{height:100%;background:var(--ld-bg)!important}body{background:var(--ld-bg);color:var(--ld-fg);box-sizing:border-box;margin:0;padding:12px;height:100%;font-family:${theme.fontFamily};font-size:${theme.fontSize}px;line-height:${theme.lineHeight};overflow:auto;overflow-wrap:anywhere}${preserveColors ? "" : "body{background:var(--ld-bg)!important;color:var(--ld-fg)!important}a{--ld-source-foreground:var(--ld-link);color:var(--ld-link)}"}img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}td,th{border-color:var(--ld-border)}pre{white-space:pre-wrap}a[data-ld-link]{cursor:pointer}`;
}
/** Validate even prepared caller data at the host. Security is additionally
 * enforced by the host-owned CSP, sandbox, MIME checks and request interception. */
export function validatePreparedDictionaryDocument(
  value: unknown,
): asserts value is PreparedDictionaryDocument {
  const p = value as PreparedDictionaryDocument;
  if (
    !p ||
    Object.keys(p).sort().join() !==
      ["version", "html", "css", "assets", "links", "warnings"].sort().join() ||
    p.version !== PRESENTATION_POLICY_VERSION ||
    typeof p.html !== "string" ||
    new TextEncoder().encode(p.html).length >
      LOCAL_DICTIONARY_LIMITS.documentBytes ||
    typeof p.css !== "string" ||
    new TextEncoder().encode(p.css).length > PRESENTATION_LIMITS.cssBytes ||
    !Array.isArray(p.assets) ||
    p.assets.length > PRESENTATION_LIMITS.assets ||
    !Array.isArray(p.links) ||
    p.links.length > PRESENTATION_LIMITS.links ||
    !Array.isArray(p.warnings) ||
    p.warnings.length > 8 ||
    p.warnings.some(
      (w) =>
        ![
          "active-content-removed",
          "styles-limited",
          "assets-unavailable",
        ].includes(w),
    )
  )
    throw new PresentationPolicyError("invalid-request");
  const ids = new Set<string>();
  for (const a of p.assets) {
    if (
      !a ||
      !["id,path", "data,id,path"].includes(Object.keys(a).sort().join()) ||
      !safeId(a.id) ||
      ids.has(a.id) ||
      typeof a.path !== "string" ||
      canonicalDictionaryLogicalPath(a.path) !== a.path
    )
      throw new PresentationPolicyError("invalid-request");
    if ("data" in a) {
      const bytes = decodeDictionaryInlineAsset(a.data);
      const info = bytes && dictionaryMediaInfo(a.path, bytes);
      if (!info || (info.kind !== "image" && info.kind !== "font"))
        throw new PresentationPolicyError("invalid-request");
    }
    ids.add(a.id);
  }
  const links = new Set<string>();
  for (const l of p.links) {
    if (!l || !safeId(l.id) || links.has(l.id))
      throw new PresentationPolicyError("invalid-request");
    links.add(l.id);
    const keys = Object.keys(l).sort().join();
    if (l.kind === "entry") {
      if (
        keys !== "id,kind,word" ||
        typeof l.word !== "string" ||
        !l.word.trim() ||
        new TextEncoder().encode(l.word).length > 1024 ||
        l.word.includes("\0")
      )
        throw new PresentationPolicyError("invalid-request");
    } else if (l.kind === "audio") {
      if (keys !== "assetId,id,kind" || !ids.has(l.assetId))
        throw new PresentationPolicyError("invalid-request");
    } else if (l.kind === "external") {
      if (keys !== "id,kind,url" || safeExternalLink(l.url) !== l.url)
        throw new PresentationPolicyError("invalid-request");
    } else throw new PresentationPolicyError("invalid-request");
  }
}
