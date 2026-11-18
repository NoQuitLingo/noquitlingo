import { parse, type DefaultTreeAdapterMap } from "parse5";
import { canonicalDictionaryLogicalPath } from "./presentation/policy";

/** Compatibility, NOT a sanitizer or sandbox. Ordinary publisher attributes,
 * script text, handlers and CSS remain byte-for-byte unchanged. Only MDict's
 * format-level file/entry/sound aliases need translation to the local host. */
export function dictionaryRuntimeDocument(
  html: string,
  directory: string,
  stylesheets: string[],
  actionPath: string,
): string {
  if (new TextEncoder().encode(html).length > 2 * 1024 * 1024)
    throw new Error("limit-exceeded");
  if (!/^\/__actions_[a-zA-Z0-9_-]+\/$/.test(actionPath))
    throw new Error("invalid-request");
  const tree = parse(html, { sourceCodeLocationInfo: true });
  const edits: { start: number; end: number; text: string }[] = [];
  let count = 0;
  let head =
    tree.childNodes.find((node) => node.nodeName === "#documentType")
      ?.sourceCodeLocation?.endOffset ?? 0;
  const linked = new Set<string>();
  const encodePath = (path: string) =>
    path.split("/").map(encodeURIComponent).join("/");
  const base = (directory ? directory + "/" : "") + "entry.html";
  function walk(node: DefaultTreeAdapterMap["node"], depth: number) {
    if (++count > 20000 || depth > 64) throw new Error("limit-exceeded");
    if ("tagName" in node) {
      if (node.tagName === "head")
        head = node.sourceCodeLocation?.startTag?.endOffset ?? head;
      if (
        node.tagName === "link" &&
        node.attrs.some(
          (a) => a.name === "rel" && a.value.toLowerCase() === "stylesheet",
        )
      ) {
        const value = node.attrs.find((a) => a.name === "href")?.value;
        if (value) linked.add(value);
      }
      for (const attr of node.attrs) {
        const location = node.sourceCodeLocation?.attrs?.[attr.name];
        if (
          attr.name === "href" &&
          /^(entry|sound):\/\//i.test(attr.value) &&
          location
        ) {
          const kind = attr.value.slice(0, 5).toLowerCase();
          edits.push({
            start: location.startOffset,
            end: location.endOffset,
            text: `href="${actionPath}${kind}/${encodeURIComponent(attr.value.slice(8))}"`,
          });
          continue;
        }
        if (
          !["src", "href", "poster"].includes(attr.name) ||
          !/^file:\/\/[^/]/i.test(attr.value)
        )
          continue;
        let logical: string | undefined;
        try {
          logical = canonicalDictionaryLogicalPath(
            decodeURIComponent(attr.value.slice(7).split(/[?#]/, 1)[0]),
            base,
          );
        } catch {
          /* unsupported alias remains blocked */
        }
        if (logical && location)
          edits.push({
            start: location.startOffset,
            end: location.endOffset,
            text: `${attr.name}="/${encodePath(logical)}"`,
          });
      }
    }
    if ("childNodes" in node)
      for (const child of node.childNodes) walk(child, depth + 1);
    if ("tagName" in node && node.tagName === "template" && "content" in node)
      walk(
        node.content as DefaultTreeAdapterMap["documentFragment"],
        depth + 1,
      );
  }
  walk(tree, 0);
  const dependencies = stylesheets
    .filter((path) => !linked.has(path))
    .map((path) => `<link rel="stylesheet" href="${encodePath(path)}">`)
    .join("");
  edits.push({
    start: head,
    end: head,
    text: '<meta charset="utf-8">' + dependencies,
  });
  for (const edit of edits.sort((a, b) => b.start - a.start))
    html = html.slice(0, edit.start) + edit.text + html.slice(edit.end);
  return html;
}
