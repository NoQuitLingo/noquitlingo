import { LOCAL_DICTIONARY_LIMITS } from "./types";
/** Discovery contains safe logical names and opaque file identities, not locators. */
export type DiscoveredFile = {
  fileId: string;
  relativePath: string;
  size: string;
  identity: string;
};
export type DiscoveredDictionary = {
  mdx: DiscoveredFile;
  mdds: DiscoveredFile[];
  stylesheets: string[];
  resourceRoot: string;
  warnings: string[];
};
const basename = (path: string) => path.split("/").pop() ?? "";
const parent = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
const stem = (file: DiscoveredFile) => basename(file.relativePath).slice(0, -4);
/** Technical file ordering is stable across UI locales/platforms, not product copy. */
const natural = (a: string, b: string) => {
  const left = a.split(/([0-9]+)/);
  const right = b.split(/([0-9]+)/);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    if (i % 2 === 1) {
      const x = left[i].replace(/^0+/, "") || "0";
      const y = right[i].replace(/^0+/, "") || "0";
      if (x.length !== y.length) return x.length - y.length;
      if (x !== y) return x < y ? -1 : 1;
    } else return left[i] < right[i] ? -1 : 1;
  }
  return left.length - right.length || (a < b ? -1 : a > b ? 1 : 0);
};
/** Does not guess unrelated resource archives. Ambiguity is surfaced, not merged. */
export function pairDictionaryFiles(
  files: DiscoveredFile[],
): DiscoveredDictionary[] {
  if (files.length > LOCAL_DICTIONARY_LIMITS.files)
    throw new Error("limit-exceeded");
  const mdxs = files.filter((f) => /\.mdx$/i.test(f.relativePath));
  if (mdxs.length > LOCAL_DICTIONARY_LIMITS.sources)
    throw new Error("limit-exceeded");
  const mdds = files.filter((f) => /\.mdd$/i.test(f.relativePath));
  return mdxs
    .sort((a, b) => natural(a.relativePath, b.relativePath))
    .map((mdx) => {
      const root = parent(mdx.relativePath);
      const name = stem(mdx).toLowerCase();
      const warnings: string[] = [];
      const peers = mdxs.filter(
        (f) =>
          parent(f.relativePath) === root && stem(f).toLowerCase() === name,
      );
      const candidates = mdds
        .filter((f) => {
          if (parent(f.relativePath) !== root) return false;
          const candidate = stem(f).toLowerCase();
          return (
            candidate === name ||
            (candidate.startsWith(name + ".") &&
              /^\d+$/.test(candidate.slice(name.length + 1)))
          );
        })
        .sort((a, b) => {
          const part = (f: DiscoveredFile) =>
            stem(f).toLowerCase() === name
              ? 0
              : Number(stem(f).slice(name.length + 1));
          return part(a) - part(b) || natural(a.relativePath, b.relativePath);
        });
      const parts = candidates.map((f) =>
        stem(f).toLowerCase() === name
          ? 0
          : Number(stem(f).slice(name.length + 1)),
      );
      if (peers.length > 1 || new Set(parts).size !== parts.length)
        warnings.push("ambiguous-pairing");
      if (!candidates.length) warnings.push("media-unavailable");
      if (candidates.length > 32) warnings.push("media-limit");
      if (parts.length && (!parts.includes(0) || parts.some((n, i) => n !== i)))
        warnings.push("incomplete-media");
      const css = files.filter(
        (f) =>
          parent(f.relativePath) === root && /\.css$/i.test(f.relativePath),
      );
      const exact = css.filter((f) => stem(f).toLowerCase() === name);
      const stylesheets = (
        exact.length === 1 ? exact : css.length === 1 ? css : []
      ).map((f) => basename(f.relativePath));
      if (css.length > 1 && exact.length !== 1)
        warnings.push("ambiguous-stylesheets");
      return {
        mdx,
        mdds:
          warnings.includes("ambiguous-pairing") ||
          warnings.includes("media-limit")
            ? []
            : candidates,
        resourceRoot: root,
        stylesheets,
        warnings,
      };
    });
}
/** Only a completely enumerated parent proves absence. Interrupted/limited
 * scans retain registrations; discoveries may still update independent sources. */
export function absentFromCompletedScan(
  relativePath: string,
  seen: Set<string>,
  completedDirectories: Set<string>,
): boolean {
  return (
    !seen.has(relativePath) && completedDirectories.has(parent(relativePath))
  );
}
