import {
  parse,
  serialize,
  defaultTreeAdapter,
  type DefaultTreeAdapterMap,
} from "parse5";
import { sanitizeDictionaryCss, type CssPreparationContext } from "./css";
import { LOCAL_DICTIONARY_LIMITS } from "../types";
import { dictionaryInlineAsset } from "./inline";
import {
  PRESENTATION_POLICY_VERSION,
  PRESENTATION_LIMITS,
  PresentationPolicyError,
  fragmentId,
  canonicalDictionaryLogicalPath,
  resolveDictionaryLogicalPath,
  safeExternalLink,
  validatePreparedDictionaryDocument,
  type DictionaryAsset,
  type DictionaryLink,
  type PreparedDictionaryDocument,
} from "./policy";

type Node = DefaultTreeAdapterMap["node"];
type Parent = DefaultTreeAdapterMap["parentNode"];
type Element = DefaultTreeAdapterMap["element"];
const permitted = new Set(
  "div p span a b strong em i u s del ins small big sub sup q blockquote pre code br hr table thead tbody tfoot tr td th caption colgroup col dl dt dd ul ol li h1 h2 h3 h4 h5 h6 img mark ruby rt rp figure figcaption address abbr cite dfn kbd samp var section article details summary".split(
    " ",
  ),
);
const dropped = new Set(
  "script iframe frame frameset object embed form input textarea select option template svg math canvas noscript base meta button video track".split(
    " ",
  ),
);
const attributes = new Set([
  "class",
  "title",
  "alt",
  "lang",
  "colspan",
  "rowspan",
  "scope",
  "start",
  "value",
  "width",
  "height",
  "align",
  "valign",
]);
const isElement = (node: Node): node is Element => "tagName" in node;
export interface PrepareDictionaryOptions {
  text: string;
  assetBase: string;
  stylesheets?: string[];
  /** Explicit logical document key when the native format supplies one. */
  documentPath?: string;
  stylesheet?: (path: string) => Promise<string | undefined>;
}
/** Inert parse5 trees never enter a browser/RN DOM before allowlist processing.
 * CSS is separately parsed, imports bounded, and every emitted URL is scoped. */
export async function prepareDictionaryDocument(
  options: PrepareDictionaryOptions,
): Promise<PreparedDictionaryDocument> {
  if (
    new TextEncoder().encode(options.text).length >
      LOCAL_DICTIONARY_LIMITS.documentBytes ||
    !(
      options.assetBase.startsWith("noquitlingo-dictionary://assets/") ||
      options.assetBase.startsWith(
        "https://appassets.androidplatform.net/dictionary/",
      )
    ) ||
    !options.assetBase.endsWith("/asset/")
  )
    throw new PresentationPolicyError("invalid-request");
  const documentBase = options.documentPath ?? "";
  if (
    documentBase &&
    canonicalDictionaryLogicalPath(documentBase) !== documentBase
  )
    throw new PresentationPolicyError("invalid-request");
  const assets: DictionaryAsset[] = [];
  const links: DictionaryLink[] = [];
  const assetByPath = new Map<string, DictionaryAsset>();
  const warnings = new Set<string>();
  const cssParts: string[] = [];
  const asset = (raw: string, base = "") => {
    if (/^data:/i.test(raw)) {
      const cached = assetByPath.get(raw);
      if (cached) return options.assetBase + cached.id;
      const inline =
        assets.length < PRESENTATION_LIMITS.assets &&
        dictionaryInlineAsset(raw, `a${assets.length}`);
      if (!inline) {
        warnings.add("assets-unavailable");
        return;
      }
      assets.push(inline);
      assetByPath.set(raw, inline);
      return options.assetBase + inline.id;
    }
    // MDict uses file://COLImg/... as an archive-relative alias. Never pass
    // it to a browser/filesystem loader; absolute file:/// URLs stay denied.
    const path = resolveDictionaryLogicalPath(
      /^file:\/\/[^/\\]/i.test(raw) ? raw.slice(7) : raw,
      base,
    );
    if (!path) {
      warnings.add("assets-unavailable");
      return;
    }
    let a = assetByPath.get(path);
    if (!a) {
      if (assets.length >= PRESENTATION_LIMITS.assets) {
        warnings.add("assets-unavailable");
        return;
      }
      a = { id: `a${assets.length}`, path };
      assetByPath.set(path, a);
      assets.push(a);
    }
    return options.assetBase + a.id;
  };
  const sheets = new Map<string, Promise<string | undefined>>();
  const emittedSheets = new Set<string>();
  const stylesheet = options.stylesheet
    ? (path: string) => {
        const cached = sheets.get(path);
        if (cached) return cached;
        if (sheets.size >= PRESENTATION_LIMITS.cssImports)
          throw new PresentationPolicyError("limit-exceeded");
        const loaded = options.stylesheet!(path);
        sheets.set(path, loaded);
        return loaded;
      }
    : undefined;
  const css: CssPreparationContext = {
    bytes: 0,
    nodes: 0,
    imports: 0,
    active: new Set(),
    warnings,
    asset,
    stylesheet,
  };
  const appendStylesheet = async (path: string) => {
    // MDX entries often link the same adjacent stylesheet the host discovered.
    // Fetching was already single-flight, but parsing/emitting twice doubled
    // work and could falsely exhaust the CSS byte/node budget.
    if (emittedSheets.has(path)) return;
    emittedSheets.add(path);
    css.active.add(path);
    try {
      const text = await stylesheet!(path);
      if (text !== undefined)
        cssParts.push(await sanitizeDictionaryCss(text, css, path));
      else warnings.add("styles-limited");
    } finally {
      css.active.delete(path);
    }
  };
  const addLink = (link: Omit<DictionaryLink, "id">) => {
    if (links.length >= PRESENTATION_LIMITS.links) {
      // Optional audio/navigation must not erase an otherwise safe definition.
      // Keep the full text, make excess actions inert, and report degradation.
      warnings.add("assets-unavailable");
      return;
    }
    const next = { ...link, id: `l${links.length}` } as DictionaryLink;
    links.push(next);
    return next.id;
  };
  const audioLink = (raw: string) => {
    const url = asset(raw.replace(/^sound:\/\//i, ""), documentBase);
    if (!url) return undefined;
    return addLink({
      kind: "audio",
      assetId: url.slice(options.assetBase.length),
    } as Omit<DictionaryLink, "id">);
  };
  const anchor = (element: Element, raw: string) => {
    element.attrs = element.attrs.filter((a) => a.name !== "href");
    if (raw.startsWith("#")) {
      try {
        element.attrs.push({
          name: "href",
          value: "#" + fragmentId(decodeURIComponent(raw.slice(1))),
        });
      } catch {
        warnings.add("active-content-removed");
      }
      return;
    }
    let id: string | undefined;
    if (/^entry:\/\//i.test(raw)) {
      let word: string;
      try {
        word = decodeURIComponent(raw.slice(8).split("#", 1)[0]);
      } catch {
        return;
      }
      if (
        !word.trim() ||
        word.includes("\0") ||
        new TextEncoder().encode(word).length > 1024
      )
        return;
      id = addLink({ kind: "entry", word } as Omit<DictionaryLink, "id">);
    } else if (
      /^sound:\/\//i.test(raw) ||
      /\.(?:mp3|wav|ogg|m4a)(?:[?#].*)?$/i.test(raw)
    )
      id = audioLink(raw);
    else {
      const url = safeExternalLink(raw);
      if (url)
        id = addLink({ kind: "external", url } as Omit<DictionaryLink, "id">);
    }
    if (id)
      element.attrs.push(
        { name: "href", value: "#" },
        { name: "data-ld-link", value: id },
      );
    else warnings.add("active-content-removed");
  };
  let nodes = 0;
  const count = () => {
    if (++nodes > PRESENTATION_LIMITS.nodes)
      throw new PresentationPolicyError("limit-exceeded");
  };
  const tree = parse(options.text, {
    scriptingEnabled: false,
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(...args) {
        count();
        return defaultTreeAdapter.createElement(...args);
      },
      createCommentNode(...args) {
        count();
        return defaultTreeAdapter.createCommentNode(...args);
      },
      insertText(parent, text) {
        if (
          defaultTreeAdapter.getChildNodes(parent).at(-1)?.nodeName !== "#text"
        )
          count();
        defaultTreeAdapter.insertText(parent, text);
      },
      insertTextBefore(parent, text, before) {
        count();
        defaultTreeAdapter.insertTextBefore(parent, text, before);
      },
    },
  });
  const rawAttr = (element: Element, name: string) =>
    element.attrs.find((a) => a.name === name && !a.namespace)?.value;
  async function clean(parent: Parent, depth: number) {
    if (depth > PRESENTATION_LIMITS.depth)
      throw new PresentationPolicyError("limit-exceeded");
    const children = [...parent.childNodes];
    const output: DefaultTreeAdapterMap["childNode"][] = [];
    for (const node of children) {
      if (node.nodeName === "#text") {
        output.push(node);
        continue;
      }
      if (!isElement(node)) continue;
      if (
        node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
        dropped.has(node.tagName)
      ) {
        warnings.add("active-content-removed");
        continue;
      }
      if (node.tagName === "style") {
        const text = node.childNodes
          .filter((n) => n.nodeName === "#text")
          .map((n) => ("value" in n ? n.value : ""))
          .join("");
        cssParts.push(await sanitizeDictionaryCss(text, css));
        continue;
      }
      if (node.tagName === "link") {
        const href = rawAttr(node, "href");
        const path = href && resolveDictionaryLogicalPath(href, documentBase);
        if (
          rawAttr(node, "rel")
            ?.toLowerCase()
            .split(/\s+/)
            .includes("stylesheet") &&
          path?.toLowerCase().endsWith(".css") &&
          stylesheet
        ) {
          await appendStylesheet(path);
        } else warnings.add("active-content-removed");
        continue;
      }
      if (node.tagName === "audio") {
        const src =
          rawAttr(node, "src") ??
          node.childNodes
            .filter(isElement)
            .map((n) => rawAttr(n, "src"))
            .find(Boolean);
        const id = src && audioLink(src);
        if (!id) {
          warnings.add("assets-unavailable");
          continue;
        }
        node.tagName = node.nodeName = "a";
        node.attrs = [
          { name: "href", value: "#" },
          { name: "data-ld-link", value: id },
        ];
        node.childNodes = [{ nodeName: "#text", value: "▶", parentNode: node }];
        output.push(node);
        continue;
      }
      if (
        ["html", "head", "body"].includes(node.tagName) ||
        !permitted.has(node.tagName)
      ) {
        await clean(node, depth + 1);
        output.push(...node.childNodes);
        continue;
      }
      if (node.attrs.length > PRESENTATION_LIMITS.attributes)
        throw new PresentationPolicyError("limit-exceeded");

      const open =
        node.tagName === "details" && rawAttr(node, "open") !== undefined;
      const href = rawAttr(node, "href");
      const src = rawAttr(node, "src");
      const srcset = rawAttr(node, "srcset");
      const style = rawAttr(node, "style");
      const id = rawAttr(node, "id");
      if (
        node.attrs.some(
          (a) =>
            /^on/i.test(a.name) ||
            ["srcdoc", "name", "autoplay", "formaction"].includes(a.name),
        )
      )
        warnings.add("active-content-removed");
      node.attrs = node.attrs.filter(
        (a) => !a.namespace && attributes.has(a.name) && a.value.length <= 1024,
      );
      if (open) node.attrs.push({ name: "open", value: "" });
      if (id && id.length <= 256)
        node.attrs.push({ name: "id", value: fragmentId(id) });
      if (style) {
        const value = await sanitizeDictionaryCss(
          style,
          css,
          documentBase,
          true,
        );
        if (value) node.attrs.push({ name: "style", value });
      }
      if (node.tagName === "a" && href) anchor(node, href);
      if (node.tagName === "img") {
        const url = src && asset(src, documentBase);
        if (url) {
          const image = assets.find((a) => options.assetBase + a.id === url)!;
          node.attrs.push(
            { name: "src", value: url },
            { name: "data-ld-src", value: image.path },
          );
        }
        if (srcset?.includes(":")) warnings.add("assets-unavailable");
        else if (srcset) {
          const values: string[] = [];
          // Strict finite subset: comma-free logical URLs and optional numeric
          // width/density descriptors. Unsupported grammar is explicitly dropped.
          if (srcset.length > 16 * 1024)
            throw new PresentationPolicyError("limit-exceeded");
          for (const candidate of srcset.split(",")) {
            const parts = candidate.trim().split(/\s+/);
            const descriptor = parts[1];
            if (
              parts.length > 2 ||
              (descriptor && !/^[0-9]+(?:\.[0-9]+)?[wx]$/.test(descriptor))
            ) {
              warnings.add("assets-unavailable");
              continue;
            }
            const amount = descriptor ? Number(descriptor.slice(0, -1)) : 1;
            if (
              !Number.isFinite(amount) ||
              amount <= 0 ||
              (descriptor?.endsWith("w") &&
                (!Number.isInteger(amount) || amount > 8192)) ||
              (descriptor?.endsWith("x") && amount > 8)
            ) {
              warnings.add("assets-unavailable");
              continue;
            }
            const rewritten = asset(parts[0], documentBase);
            if (!rewritten) {
              warnings.add("assets-unavailable");
              continue;
            }
            values.push(rewritten + (descriptor ? " " + descriptor : ""));
          }
          if (values.length)
            node.attrs.push({ name: "srcset", value: values.join(", ") });
        }
        node.attrs.push(
          { name: "loading", value: "lazy" },
          { name: "referrerpolicy", value: "no-referrer" },
        );
      }
      await clean(node, depth + 1);
      output.push(node);
    }
    parent.childNodes = output;
    output.forEach((node) => {
      node.parentNode = parent;
    });
  }
  await clean(tree, 0);
  for (const path of options.stylesheets ?? []) {
    if (
      !options.stylesheet ||
      canonicalDictionaryLogicalPath(path) !== path ||
      !path.toLowerCase().endsWith(".css")
    ) {
      warnings.add("assets-unavailable");
      continue;
    }
    await appendStylesheet(path);
  }
  const prepared: PreparedDictionaryDocument = {
    version: PRESENTATION_POLICY_VERSION,
    html: serialize(tree),
    css: cssParts.join("\n"),
    assets,
    links,
    warnings: [...warnings],
  };
  validatePreparedDictionaryDocument(prepared);
  return prepared;
}
