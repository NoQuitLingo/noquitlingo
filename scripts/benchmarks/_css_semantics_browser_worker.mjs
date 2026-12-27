import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";

const APPROVED_KINDS = [
  "emphasis",
  "strong",
  "underline",
  "strikethrough",
  "superscript",
  "subscript",
];

const ORACLE_RESET = `<style id="noquitlingo-css-oracle-reset">
:where(*) {
  display: initial;
  visibility: visible;
}
:where(h1,h2,h3,h4,h5,h6,th,a,abbr,b,strong,em,i,cite,address,var,dfn,u,ins,s,strike,del,sup,sub,small) {
  font-style: inherit;
  font-weight: inherit;
  text-decoration-line: none;
  vertical-align: baseline;
}
</style>`;

const ORACLE_SHELL = `<!doctype html><html><head>${ORACLE_RESET}</head><body></body></html>`;

function normalizePath(value) {
  return path.posix
    .normalize(String(value || "").replaceAll("\\", "/"))
    .replace(/^\.\//, "");
}

function resolveSourceResource(documentPath, value) {
  const raw = String(value || "").trim();
  if (!raw || raw.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    return null;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(raw.split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
  return normalizePath(
    path.posix.join(path.posix.dirname(documentPath), decoded),
  );
}

function pruneUnavailableStylesheets(node, documentPath, availableResources) {
  if (!node || typeof node !== "object") return;
  node.c = (node.c || []).filter((child) => {
    if (!child || typeof child !== "object") return false;
    if (String(child.n || "").toLowerCase() === "link") {
      const attributes = new Map(
        (child.a || [])
          .filter(
            (attribute) => Array.isArray(attribute) && attribute.length >= 2,
          )
          .map((attribute) => [
            String(attribute[0]).toLowerCase(),
            attribute[1],
          ]),
      );
      const relations = String(attributes.get("rel") || "")
        .toLowerCase()
        .split(/\s+/);
      const href = String(attributes.get("href") || "");
      const resource = resolveSourceResource(documentPath, href);
      if (
        relations.includes("stylesheet") &&
        resource &&
        !availableResources.has(resource) &&
        /_calibre_\d+\.css$/i.test(resource)
      ) {
        return false;
      }
    }
    pruneUnavailableStylesheets(child, documentPath, availableResources);
    return true;
  });
}

function matchSourceDocument(name, sourceDocuments) {
  const normalized = normalizePath(decodeURIComponent(name));
  const matches = sourceDocuments
    .filter(
      (source) => normalized === source || normalized.endsWith(`/${source}`),
    )
    .sort();
  return matches.length === 1 ? matches[0] : null;
}

function parseArguments(argv) {
  const result = {};
  for (let index = 2; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) {
      throw new Error(`Invalid argument near ${key || "<end>"}`);
    }
    result[key.slice(2)] = value;
  }
  for (const required of ["prepared-root", "source-documents", "output"]) {
    if (!result[required]) throw new Error(`Missing --${required}`);
  }
  return result;
}

const args = parseArguments(process.argv);
const preparedRoot = path.resolve(args["prepared-root"]);
const preparedRootUrl = `${pathToFileURL(preparedRoot).href.replace(/\/$/, "")}/`;
const sourceDocuments = JSON.parse(
  await fs.readFile(args["source-documents"], "utf8"),
)
  .map(normalizePath)
  .filter(Boolean);
const manifest = JSON.parse(
  await fs.readFile(
    path.join(preparedRoot, "calibre-book-manifest.json"),
    "utf8",
  ),
);

const browser = await chromium.launch({
  headless: true,
  args: ["--allow-file-access-from-files", "--disable-background-networking"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  colorScheme: "light",
  reducedMotion: "reduce",
});

const documents = [];
const generatedDocuments = [];
const availableResources = new Set(
  Object.keys(manifest.files || {}).map(normalizePath),
);
const oraclePath = path.join(preparedRoot, ".noquitlingo-css-oracle.html");
await fs.writeFile(oraclePath, ORACLE_SHELL, "utf8");
const page = await context.newPage();
await page.route("**/*", async (route) => {
  const url = route.request().url();
  if (url.startsWith(preparedRootUrl) || url.startsWith("data:")) {
    await route.continue();
  } else {
    await route.abort("blockedbyclient");
  }
});
await page.goto(pathToFileURL(oraclePath).href, {
  waitUntil: "load",
  timeout: 30_000,
});
try {
  for (const [spineIndex, name] of (manifest.spine || []).entries()) {
    const metadata = manifest.files?.[name] || {};
    if (!metadata.is_html) continue;
    const sourceDocument = matchSourceDocument(name, sourceDocuments);
    if (!sourceDocument) {
      generatedDocuments.push(normalizePath(name));
      continue;
    }
    const preparedPath = path.join(
      preparedRoot,
      ...normalizePath(name).split("/"),
    );
    const payload = JSON.parse(await fs.readFile(preparedPath, "utf8"));
    if (
      payload.version !== 1 ||
      !payload.tree ||
      typeof payload.tree !== "object"
    ) {
      throw new Error(`Unsupported Calibre prepared DOM schema in ${name}`);
    }
    pruneUnavailableStylesheets(payload.tree, name, availableResources);
    await page.evaluate(
      async ({ tree, nsMap, baseUrl }) => {
        const PREFIXES = new Map([
          ["http://www.w3.org/2000/svg", "svg"],
          ["http://www.w3.org/1999/xlink", "xlink"],
          ["http://www.w3.org/1998/Math/MathML", "math"],
          ["http://www.w3.org/XML/1998/namespace", "xml"],
          ["http://www.idpf.org/2007/ops", "epub"],
        ]);
        const blockedElements = new Set([
          "base",
          "embed",
          "iframe",
          "object",
          "script",
        ]);
        const resetStyle = document
          .getElementById("noquitlingo-css-oracle-reset")
          .cloneNode(true);
        document.head.replaceChildren(resetStyle);
        document.body.replaceChildren();
        for (const element of [
          document.documentElement,
          document.head,
          document.body,
        ]) {
          for (const attribute of [...element.attributes]) {
            element.removeAttributeNode(attribute);
          }
        }
        const stylesheetLoads = [];
        const applyAttributes = (source, element) => {
          for (const attribute of source?.a || []) {
            if (!Array.isArray(attribute) || attribute.length < 2) continue;
            const name = String(attribute[0] || "");
            if (!name || name.toLowerCase().startsWith("on")) continue;
            const namespace = attribute[2] ? nsMap[attribute[2]] : null;
            if (namespace) {
              const prefix = PREFIXES.get(namespace) || "ns";
              element.setAttributeNS(
                namespace,
                `${prefix}:${name}`,
                String(attribute[1] ?? ""),
              );
            } else {
              element.setAttribute(name, String(attribute[1] ?? ""));
            }
          }
        };
        const appendNode = (source, parent) => {
          if (!source || typeof source !== "object") return;
          const name = String(source.n || "").toLowerCase();
          if (!name) {
            if (source.l) parent.appendChild(document.createTextNode(source.l));
            return;
          }
          if (blockedElements.has(name)) {
            if (source.l) parent.appendChild(document.createTextNode(source.l));
            return;
          }
          const namespace = source.s ? nsMap[source.s] : null;
          const element = namespace
            ? document.createElementNS(namespace, source.n)
            : document.createElement(source.n);
          applyAttributes(source, element);
          const isStylesheet =
            name === "link" &&
            String(element.getAttribute("rel") || "")
              .toLowerCase()
              .split(/\s+/)
              .includes("stylesheet");
          let settleStylesheet = null;
          if (isStylesheet) {
            element.setAttribute("type", "text/css");
            stylesheetLoads.push(
              new Promise((resolve) => {
                let settled = false;
                settleStylesheet = () => {
                  if (settled) return;
                  settled = true;
                  resolve();
                };
                element.addEventListener("load", settleStylesheet, {
                  once: true,
                });
                element.addEventListener("error", settleStylesheet, {
                  once: true,
                });
                setTimeout(settleStylesheet, 1_000);
              }),
            );
          }
          parent.appendChild(element);
          if (element.sheet && settleStylesheet) settleStylesheet();
          if (source.x) element.appendChild(document.createTextNode(source.x));
          for (const child of source.c || []) appendNode(child, element);
          if (source.l) parent.appendChild(document.createTextNode(source.l));
        };

        const base = document.createElement("base");
        base.href = baseUrl;
        document.head.appendChild(base);
        applyAttributes(tree, document.documentElement);
        for (const source of tree.c || []) {
          const name = String(source?.n || "").toLowerCase();
          const target =
            name === "head"
              ? document.head
              : name === "body"
                ? document.body
                : null;
          if (!target) continue;
          applyAttributes(source, target);
          if (source.x) target.appendChild(document.createTextNode(source.x));
          for (const child of source.c || []) {
            if (
              !["base", "meta"].includes(String(child?.n || "").toLowerCase())
            ) {
              appendNode(child, target);
            }
          }
        }
        await Promise.all(stylesheetLoads);
      },
      {
        tree: payload.tree,
        nsMap: payload.ns_map || [],
        baseUrl: pathToFileURL(preparedPath).href,
      },
    );
    const documentResult = await page.evaluate((approvedKinds) => {
      const STRUCTURAL_SEMANTICS = new Map([
        ["a", "link"],
        ["b", "strong"],
        ["blockquote", "blockquote"],
        ["br", "hard_break"],
        ["code", "code"],
        ["em", "emphasis"],
        ["figcaption", "figcaption"],
        ["figure", "figure"],
        ["hr", "horizontal_rule"],
        ["i", "emphasis"],
        ["img", "image"],
        ["image", "image"],
        ["li", "list_item"],
        ["math", "math"],
        ["ol", "ordered_list"],
        ["pre", "preformatted"],
        ["ruby", "ruby"],
        ["rt", "ruby_annotation"],
        ["s", "strikethrough"],
        ["strong", "strong"],
        ["sub", "subscript"],
        ["sup", "superscript"],
        ["table", "table"],
        ["td", "table_cell"],
        ["th", "table_header"],
        ["tr", "table_row"],
        ["u", "underline"],
        ["ul", "unordered_list"],
      ]);
      const BLOCK_TAGS = new Set([
        "address",
        "aside",
        "blockquote",
        "dd",
        "details",
        "div",
        "dl",
        "dt",
        "figcaption",
        "figure",
        "footer",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "header",
        "hr",
        "li",
        "main",
        "math",
        "nav",
        "ol",
        "p",
        "pre",
        "section",
        "table",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "tr",
        "ul",
      ]);
      const LEAF_BLOCK_TAGS = new Set([
        "address",
        "dd",
        "dt",
        "figcaption",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "li",
        "math",
        "p",
        "pre",
        "td",
        "th",
      ]);
      const APPROVED = new Set(approvedKinds);
      const body = document.body || document.documentElement;
      const allElements = [...body.querySelectorAll("*")];
      const domOrder = new Map(
        allElements.map((element, index) => [element, index]),
      );
      const localName = (element) => element.localName?.toLowerCase() || "";
      const navIsGenerated = (element) => {
        if (localName(element) !== "nav") return false;
        const value = [
          element.getAttribute("epub:type"),
          element.getAttribute("type"),
          element.getAttribute("role"),
          element.className,
        ]
          .join(" ")
          .toLowerCase();
        return (
          value.includes("toc") ||
          value.includes("navigation") ||
          value.includes("calibre_nav")
        );
      };
      const staticallyExcluded = (element) => {
        const name = localName(element);
        if (["script", "noscript", "style", "link", "template"].includes(name))
          return true;
        if (navIsGenerated(element)) return true;
        return (
          element.hasAttribute("hidden") ||
          element.getAttribute("aria-hidden")?.toLowerCase() === "true"
        );
      };
      const styleCache = new WeakMap();
      const styleFor = (element) => {
        let style = styleCache.get(element);
        if (!style) {
          style = getComputedStyle(element);
          styleCache.set(element, style);
        }
        return style;
      };
      const displayHidden = (element) =>
        staticallyExcluded(element) || styleFor(element).display === "none";
      const hasDisplayHiddenAncestor = (element, root) => {
        for (
          let current = element.parentElement;
          current && current !== root;
          current = current.parentElement
        ) {
          if (displayHidden(current)) return true;
        }
        return false;
      };
      const nativeSemantics = (element) => {
        const result = new Set();
        const name = localName(element);
        if (["b", "strong"].includes(name)) result.add("strong");
        if (["em", "i"].includes(name)) result.add("emphasis");
        if (name === "u") result.add("underline");
        if (name === "s") result.add("strikethrough");
        if (name === "sup") result.add("superscript");
        if (name === "sub") result.add("subscript");
        if (name === "a") {
          const epubType =
            `${element.getAttribute("epub:type") || ""} ${element.getAttribute("type") || ""}`.toLowerCase();
          const role = (element.getAttribute("role") || "").toLowerCase();
          if (epubType.includes("noteref") || role === "doc-noteref") {
            result.add("footnote_reference");
            result.add("superscript");
          }
        }
        return result;
      };
      const semanticState = (element, parentState) => {
        const style = styleFor(element);
        const semantics = new Set();
        const fontStyle = style.fontStyle.toLowerCase();
        if (fontStyle === "italic" || fontStyle.startsWith("oblique"))
          semantics.add("emphasis");
        const fontWeight = Number.parseInt(style.fontWeight, 10);
        if (Number.isFinite(fontWeight) && fontWeight >= 600)
          semantics.add("strong");
        const ownDecorations = new Set(
          style.textDecorationLine.toLowerCase().split(/\s+/).filter(Boolean),
        );
        const decorations = new Set([
          ...parentState.decorations,
          ...ownDecorations,
        ]);
        if (decorations.has("underline")) semantics.add("underline");
        if (decorations.has("line-through")) semantics.add("strikethrough");
        let verticalSemantic = parentState.verticalSemantic;
        const verticalAlign = style.verticalAlign.toLowerCase();
        if (verticalAlign === "super") verticalSemantic = "superscript";
        else if (verticalAlign === "sub") verticalSemantic = "subscript";
        if (verticalSemantic) semantics.add(verticalSemantic);
        const native = new Set([
          ...parentState.native,
          ...nativeSemantics(element),
        ]);
        for (const kind of native) {
          if (APPROVED.has(kind)) semantics.add(kind);
        }
        return {
          decorations,
          verticalSemantic,
          native,
          semantics,
        };
      };
      const rootState = {
        decorations: new Set(),
        verticalSemantic: null,
        native: new Set(),
        semantics: new Set(),
      };
      const normalizeUnits = (units, preserveWhitespace) => {
        const characters = [];
        const semanticSets = [];
        for (const unit of units) {
          for (let character of unit.text.normalize("NFC")) {
            if (character === "\u00ad") continue;
            if (character === "\u00a0") character = " ";
            if (!preserveWhitespace && /\s/u.test(character)) {
              if (characters.length && characters.at(-1) !== " ") {
                characters.push(" ");
                semanticSets.push(unit.semantics);
              }
              continue;
            }
            if (preserveWhitespace && character === "\r") character = "\n";
            characters.push(character);
            semanticSets.push(unit.semantics);
          }
        }
        if (!preserveWhitespace) {
          while (characters.at(-1) === " ") {
            characters.pop();
            semanticSets.pop();
          }
        }
        const ranges = [];
        for (const kind of approvedKinds) {
          let start = null;
          for (let index = 0; index <= characters.length; index += 1) {
            const active =
              index < semanticSets.length && semanticSets[index].has(kind);
            if (active && start === null) start = index;
            if (!active && start !== null) {
              let rangeStart = start;
              let rangeEnd = index;
              while (
                rangeStart < rangeEnd &&
                /\s/u.test(characters[rangeStart])
              )
                rangeStart += 1;
              while (
                rangeEnd > rangeStart &&
                /\s/u.test(characters[rangeEnd - 1])
              )
                rangeEnd -= 1;
              if (rangeEnd > rangeStart) {
                ranges.push({
                  kind,
                  start: rangeStart,
                  end: rangeEnd,
                  text: characters.slice(rangeStart, rangeEnd).join(""),
                });
              }
              start = null;
            }
          }
        }
        ranges.sort(
          (left, right) =>
            left.start - right.start ||
            right.end - left.end ||
            left.kind.localeCompare(right.kind),
        );
        return { text: characters.join(""), ranges };
      };
      const extractBlock = (root, skipNestedBlocks, preserveWhitespace) => {
        const units = [];
        let inheritedState = { ...rootState, visibility: "visible" };
        const ancestors = [];
        for (
          let ancestor = root.parentElement;
          ancestor;
          ancestor = ancestor.parentElement
        ) {
          ancestors.push(ancestor);
          if (ancestor === body) break;
        }
        for (const ancestor of ancestors.reverse()) {
          inheritedState = semanticState(ancestor, inheritedState);
          inheritedState.visibility = ["hidden", "collapse"].includes(
            styleFor(ancestor).visibility,
          )
            ? "hidden"
            : "visible";
        }
        const walk = (node, state, isRoot = false) => {
          if (node.nodeType === Node.TEXT_NODE) {
            if (state.visibility !== "hidden") {
              units.push({
                text: node.nodeValue || "",
                semantics: state.semantics,
              });
            }
            return;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          const element = node;
          if (displayHidden(element)) return;
          const name = localName(element);
          if (skipNestedBlocks && !isRoot && BLOCK_TAGS.has(name)) return;
          const next = semanticState(element, state);
          next.visibility = ["hidden", "collapse"].includes(
            styleFor(element).visibility,
          )
            ? "hidden"
            : "visible";
          if (name === "br") {
            if (next.visibility !== "hidden")
              units.push({ text: "\n", semantics: new Set() });
            return;
          }
          if (["img", "image"].includes(name)) return;
          for (const child of element.childNodes) walk(child, next);
        };
        walk(root, inheritedState, true);
        return normalizeUnits(units, preserveWhitespace);
      };
      const containsLeaf = new Set();
      for (const element of allElements) {
        if (!LEAF_BLOCK_TAGS.has(localName(element))) continue;
        for (
          let parent = element.parentElement;
          parent && parent !== body;
          parent = parent.parentElement
        ) {
          containsLeaf.add(parent);
        }
      }
      const claimed = new Set();
      const blocks = [];
      for (const element of allElements) {
        const name = localName(element);
        if (
          staticallyExcluded(element) ||
          displayHidden(element) ||
          hasDisplayHiddenAncestor(element, body)
        )
          continue;
        if (["img", "image", "hr"].includes(name)) continue;
        let claimedByAncestor = false;
        for (
          let ancestor = element.parentElement;
          ancestor;
          ancestor = ancestor.parentElement
        ) {
          if (claimed.has(ancestor)) {
            claimedByAncestor = true;
            break;
          }
          if (ancestor === body) break;
        }
        if (claimedByAncestor) continue;
        const isLeaf = LEAF_BLOCK_TAGS.has(name);
        const hasNestedLeaf = containsLeaf.has(element);
        const isFallback = BLOCK_TAGS.has(name) && !hasNestedLeaf;
        if (!isLeaf && !isFallback) continue;
        const projected = extractBlock(
          element,
          isLeaf && hasNestedLeaf,
          name === "pre",
        );
        if (!projected.text) continue;
        if (!hasNestedLeaf) claimed.add(element);
        blocks.push({
          order: blocks.length,
          dom_order: domOrder.get(element) ?? 0,
          tag: name,
          text: projected.text,
          text_length: [...projected.text].length,
          ranges: projected.ranges,
        });
      }
      blocks.sort((left, right) => left.dom_order - right.dom_order);
      blocks.forEach((block, index) => {
        block.order = index;
        delete block.dom_order;
      });

      const hiddenTexts = [];
      const collectHidden = (node, displaySuppressed = false) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const parent = node.parentElement;
          if (!parent) return;
          const hidden =
            displaySuppressed ||
            ["hidden", "collapse"].includes(styleFor(parent).visibility);
          if (hidden) {
            const normalized = (node.nodeValue || "")
              .normalize("NFC")
              .replaceAll("\u00ad", "")
              .replaceAll("\u00a0", " ")
              .replace(/\s+/gu, " ")
              .trim();
            if (normalized) hiddenTexts.push(normalized);
          }
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const element = node;
        const suppressed = displaySuppressed || displayHidden(element);
        for (const child of element.childNodes)
          collectHidden(child, suppressed);
      };
      collectHidden(body);

      const structuralSemanticCounts = {};
      const resourceReferences = [];
      for (const element of allElements) {
        const name = localName(element);
        const displaySuppressed =
          displayHidden(element) || hasDisplayHiddenAncestor(element, body);
        const visibilitySuppressed = ["hidden", "collapse"].includes(
          styleFor(element).visibility,
        );
        if (!displaySuppressed) {
          const semantic = STRUCTURAL_SEMANTICS.get(name);
          if (
            semantic &&
            !(
              visibilitySuppressed &&
              ["horizontal_rule", "image"].includes(semantic)
            )
          ) {
            structuralSemanticCounts[semantic] =
              (structuralSemanticCounts[semantic] || 0) + 1;
          }
        }
        if (!["img", "image"].includes(name)) continue;
        const value =
          element.getAttribute("src") ||
          element.getAttribute("href") ||
          element.getAttribute("xlink:href");
        if (value) {
          resourceReferences.push({
            value,
            hidden: displaySuppressed || visibilitySuppressed,
          });
        }
      }

      const matchedDeclarations = {};
      const addDeclaration = (propertyName) => {
        const normalized = String(propertyName || "").toLowerCase();
        if (!normalized) return;
        matchedDeclarations[normalized] =
          (matchedDeclarations[normalized] || 0) + 1;
      };
      const collectRules = (rules) => {
        for (const rule of rules || []) {
          if (rule instanceof CSSStyleRule) {
            let matched = false;
            try {
              matched = Boolean(document.querySelector(rule.selectorText));
            } catch {
              matched = false;
            }
            if (matched)
              for (const propertyName of rule.style)
                addDeclaration(propertyName);
            continue;
          }
          if (
            rule instanceof CSSMediaRule &&
            !matchMedia(rule.conditionText).matches
          )
            continue;
          if ("cssRules" in rule) collectRules(rule.cssRules);
        }
      };
      const stylesheetFailures = [];
      for (const stylesheet of document.styleSheets) {
        if (stylesheet.ownerNode?.id === "noquitlingo-css-oracle-reset")
          continue;
        try {
          collectRules(stylesheet.cssRules);
        } catch {
          stylesheetFailures.push(stylesheet.href || "<embedded>");
        }
      }
      for (const element of document.querySelectorAll("[style]")) {
        for (const propertyName of Array.from(element.style || []))
          addDeclaration(propertyName);
      }
      for (const link of document.querySelectorAll('link[rel~="stylesheet"]')) {
        if (!link.sheet) stylesheetFailures.push(link.href || "<missing-href>");
      }

      return {
        blocks,
        hidden_texts: [...new Set(hiddenTexts)],
        matched_declarations: matchedDeclarations,
        stylesheet_failures: [...new Set(stylesheetFailures)],
        structural_semantic_counts: structuralSemanticCounts,
        resource_references: resourceReferences,
      };
    }, APPROVED_KINDS);
    const hiddenResources = [];
    const visibleResources = [];
    for (const reference of documentResult.resource_references || []) {
      const resource = resolveSourceResource(sourceDocument, reference.value);
      if (!resource) continue;
      (reference.hidden ? hiddenResources : visibleResources).push(resource);
    }
    delete documentResult.resource_references;
    documents.push({
      document: sourceDocument,
      prepared_document: normalizePath(name),
      spine_index: spineIndex,
      calibre_generated_style_context:
        normalizePath(name) === normalizePath(manifest.title_page_name),
      ...documentResult,
      hidden_resources: [...new Set(hiddenResources)].sort(),
      visible_resources: [...new Set(visibleResources)].sort(),
    });
  }
} finally {
  await page.close();
  await context.close();
  await browser.close();
  await fs.rm(oraclePath, { force: true });
}

const blocks = [];
const semanticCounts = {};
const structuralSemanticCounts = {};
for (const document of documents) {
  for (const [kind, count] of Object.entries(
    document.structural_semantic_counts || {},
  )) {
    structuralSemanticCounts[kind] =
      (structuralSemanticCounts[kind] || 0) + Number(count || 0);
  }
  for (const block of document.blocks) {
    const copied = {
      ...block,
      document: document.document,
      order: blocks.length,
    };
    blocks.push(copied);
    for (const range of block.ranges) {
      semanticCounts[range.kind] = (semanticCounts[range.kind] || 0) + 1;
    }
  }
}
const output = {
  schema_version: 1,
  kind: "calibre_css_browser",
  browser_engine: "chromium",
  browser_version: browser.version(),
  viewport: {
    width: 1280,
    height: 720,
    color_scheme: "light",
    reduced_motion: "reduce",
  },
  generated_documents: generatedDocuments,
  documents,
  blocks,
  semantic_counts: Object.fromEntries(Object.entries(semanticCounts).sort()),
  structural_semantic_counts: Object.fromEntries(
    Object.entries(structuralSemanticCounts).sort(),
  ),
};
await fs.writeFile(args.output, `${JSON.stringify(output)}\n`, "utf8");
console.log(
  JSON.stringify({ status: "completed", document_count: documents.length }),
);
