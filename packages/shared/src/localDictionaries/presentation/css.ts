/// <reference path="./css-tree-runtime.d.ts" />
import parse from "css-tree/parser";
import walk from "css-tree/walker";
import generate from "css-tree/generator";
import { tokenize, tokenTypes } from "css-tree/tokenizer";
import { ident, List } from "css-tree/utils";
import type { CssNode, Declaration } from "css-tree";
import {
  PRESENTATION_LIMITS,
  PresentationPolicyError,
  fragmentId,
  resolveDictionaryLogicalPath,
} from "./policy";

export interface CssPreparationContext {
  bytes: number;
  imports: number;
  nodes: number;
  active: Set<string>;
  warnings: Set<string>;
  asset(raw: string, base: string): string | undefined;
  stylesheet?: (path: string) => Promise<string | undefined>;
}
const safeFunctions = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "calc",
  "min",
  "max",
  "clamp",
  "format",
  "local",
  "var",
  "counter",
  "counters",
  "linear-gradient",
  "radial-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "translate",
  "translatex",
  "translatey",
  "scale",
  "rotate",
]);
const properties =
  /^(?:--(?!ld-)[a-z0-9_-]+|(?:-webkit-)?(?:font(?:-[a-z-]+)?|text(?:-[a-z-]+)?|color|background(?:-[a-z-]+)?|border(?:-[a-z-]+)?|outline(?:-[a-z-]+)?|margin(?:-[a-z-]+)?|padding(?:-[a-z-]+)?|width|height|min-width|max-width|min-height|max-height|display|vertical-align|white-space|word-break|overflow(?:-[xy])?|float|clear|position|top|bottom|left|right|inset(?:-[a-z-]+)?|box-sizing|box-shadow|opacity|list-style(?:-[a-z-]+)?|table-layout|border-collapse|border-spacing|content|unicode-range|src|transform|direction|writing-mode))$/;
const limited = (context: CssPreparationContext) => {
  context.warnings.add("styles-limited");
};
function declaration(
  node: Declaration,
  context: CssPreparationContext,
  base: string,
): Declaration | undefined {
  if (!properties.test(node.property.toLowerCase())) {
    limited(context);
    return;
  }
  let safe = true;
  walk(node.value, (n) => {
    if (
      n.type === "Raw" ||
      (n.type === "Function" && !safeFunctions.has(n.name.toLowerCase()))
    )
      safe = false;
    if (
      (n.type === "Dimension" &&
        (!Number.isFinite(Number(n.value)) ||
          Math.abs(Number(n.value)) >
            (node.property === "font-size" ? 128 : 4096))) ||
      (n.type === "Number" && Math.abs(Number(n.value)) > 4096) ||
      (n.type === "Percentage" && Math.abs(Number(n.value)) > 1000)
    )
      safe = false;
    if (n.type === "Url") {
      const url = context.asset(n.value, base);
      if (url) n.value = url;
      else safe = false;
    }
  });
  if (!safe) {
    limited(context);
    return;
  }
  // Retain the publisher palette as the fallback, including !important and
  // inline declarations. Host-owned variables select the app palette without
  // trying to win specificity battles or overriding icon fonts/content.
  const property = node.property.toLowerCase();
  let palette: string | undefined;
  if (property === "color") palette = "--ld-source-foreground";
  if (property === "background-color") palette = "--ld-source-background";
  if (property === "background") {
    let imageOrVariable = false;
    walk(node.value, (n) => {
      if (
        n.type === "Url" ||
        (n.type === "Function" &&
          (n.name.toLowerCase() === "var" ||
            n.name.toLowerCase().includes("gradient")))
      )
        imageOrVariable = true;
    });
    if (!imageOrVariable) palette = "--ld-source-background";
  }
  if (palette) {
    const value = parse(`var(${palette},${generate(node.value)})`, {
      context: "value",
    });
    if (value.type !== "Value")
      throw new PresentationPolicyError("invalid-request");
    node.value = value;
  }
  return node;
}
async function cleanChildren(
  children: List<CssNode>,
  context: CssPreparationContext,
  base: string,
  depth: number,
): Promise<List<CssNode>> {
  if (depth > 16) throw new PresentationPolicyError("limit-exceeded");
  const output: CssNode[] = [];
  for (const node of children) {
    if (node.type === "Declaration") {
      const safe = declaration(node, context, base);
      if (safe) output.push(safe);
    } else if (node.type === "Rule") {
      if (node.prelude.type === "Raw") {
        limited(context);
        continue;
      }
      let safe = true;
      walk(node.prelude, (n) => {
        if (n.type === "Raw") safe = false;
        if (n.type === "IdSelector") n.name = fragmentId(ident.decode(n.name));
        // Image URLs become capabilities. Match publisher image sizing rules
        // against the inert logical path, not the newly issued URL/token.
        if (
          n.type === "AttributeSelector" &&
          ident.decode(n.name.name).toLowerCase() === "src"
        )
          n.name.name = "data-ld-src";
      });
      if (!safe) {
        limited(context);
        continue;
      }
      node.block.children = await cleanChildren(
        node.block.children,
        context,
        base,
        depth + 1,
      );
      if (!node.block.children.isEmpty) output.push(node);
    } else if (node.type === "Atrule") {
      const name = node.name.toLowerCase();
      if (name === "import") {
        if (
          node.prelude?.type !== "AtrulePrelude" ||
          !context.stylesheet ||
          context.active.size >= PRESENTATION_LIMITS.cssDepth ||
          ++context.imports > PRESENTATION_LIMITS.cssImports
        ) {
          limited(context);
          continue;
        }
        const values = node.prelude.children.toArray();
        if (
          values.length !== 1 ||
          !["Url", "String"].includes(values[0].type)
        ) {
          limited(context);
          continue;
        }
        const raw =
          values[0].type === "Url" || values[0].type === "String"
            ? values[0].value
            : "";
        const path = resolveDictionaryLogicalPath(raw, base);
        if (
          !path ||
          !path.toLowerCase().endsWith(".css") ||
          context.active.has(path)
        ) {
          limited(context);
          continue;
        }
        context.active.add(path);
        try {
          const css = await context.stylesheet(path);
          if (css === undefined) context.warnings.add("styles-limited");
          else {
            const cleaned = await sanitizeDictionaryCss(css, context, path);
            const imported = parse(cleaned, { context: "stylesheet" });
            if (imported.type === "StyleSheet")
              output.push(...imported.children.toArray());
          }
        } finally {
          context.active.delete(path);
        }
      } else if (
        ["font-face", "media", "supports"].includes(name) &&
        node.block &&
        node.prelude?.type !== "Raw"
      ) {
        let safe = true;
        if (node.prelude)
          walk(node.prelude, (n) => {
            if (n.type === "Raw" || n.type === "Url") safe = false;
          });
        if (!safe) {
          limited(context);
          continue;
        }
        node.block.children = await cleanChildren(
          node.block.children,
          context,
          base,
          depth + 1,
        );
        if (!node.block.children.isEmpty) output.push(node);
      } else limited(context);
    } else limited(context);
  }
  return new List<CssNode>().fromArray(output);
}
/** CSS ASTs, not regex rewriting, own the active-content/resource boundary. */
export async function sanitizeDictionaryCss(
  input: string,
  context: CssPreparationContext,
  base = "",
  inline = false,
): Promise<string> {
  context.bytes += new TextEncoder().encode(input).length;
  if (context.bytes > PRESENTATION_LIMITS.cssBytes)
    throw new PresentationPolicyError("limit-exceeded");
  // Tokenizer preflight precedes both parser and recursive AST walkers. CSS
  // strings/comments do not masquerade as structural delimiters here.
  const stack: number[] = [];
  let tokens = 0;
  tokenize(input, (type) => {
    if (++tokens > PRESENTATION_LIMITS.cssNodes * 5)
      throw new PresentationPolicyError("limit-exceeded");
    if (type === tokenTypes.Function || type === tokenTypes.LeftParenthesis)
      stack.push(tokenTypes.RightParenthesis);
    else if (type === tokenTypes.LeftCurlyBracket)
      stack.push(tokenTypes.RightCurlyBracket);
    else if (type === tokenTypes.LeftSquareBracket)
      stack.push(tokenTypes.RightSquareBracket);
    else if (type === stack.at(-1)) stack.pop();
    if (stack.length > 16) throw new PresentationPolicyError("limit-exceeded");
  });
  let ast: CssNode;
  try {
    ast = parse(input, {
      context: inline ? "declarationList" : "stylesheet",
      parseCustomProperty: true,
    });
  } catch (error) {
    if (error instanceof RangeError)
      throw new PresentationPolicyError("limit-exceeded");
    limited(context);
    return "";
  }
  walk(ast, () => {
    if (++context.nodes > PRESENTATION_LIMITS.cssNodes)
      throw new PresentationPolicyError("limit-exceeded");
  });
  if (ast.type !== "StyleSheet" && ast.type !== "DeclarationList") {
    limited(context);
    return "";
  }
  ast.children = await cleanChildren(ast.children, context, base, 0);
  return generate(ast);
}
