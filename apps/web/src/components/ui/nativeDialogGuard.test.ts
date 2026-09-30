import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"]);
const nativeDialogNames = new Set(["alert", "confirm", "prompt"]);
const browserGlobals = new Set(["window", "globalThis", "self"]);
const customModalPattern = /aria-modal\s*=\s*["'{]?true/;

function usesNativeDialog(source: string): boolean {
  const file = ts.createSourceFile(
    "source.tsx",
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TSX,
  );
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(node)) {
      let callee: ts.Expression = node.expression;
      while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
      if (ts.isIdentifier(callee)) {
        found = nativeDialogNames.has(callee.text);
      } else if (
        (ts.isPropertyAccessExpression(callee) ||
          ts.isElementAccessExpression(callee)) &&
        ts.isIdentifier(callee.expression) &&
        browserGlobals.has(callee.expression.text)
      ) {
        const name = ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : ts.isStringLiteralLike(callee.argumentExpression)
            ? callee.argumentExpression.text
            : undefined;
        found = name !== undefined && nativeDialogNames.has(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const collectSourceFiles = (directory: string): string[] => {
  const entries = readdirSync(directory);
  const files: string[] = [];

  for (const entry of entries) {
    const entryPath = join(directory, entry);
    const stats = statSync(entryPath);

    if (stats.isDirectory()) {
      files.push(...collectSourceFiles(entryPath));
      continue;
    }

    if (
      sourceExtensions.has(extname(entryPath)) &&
      !entryPath.includes(".test.") &&
      !entryPath.includes(".behavior.")
    ) {
      files.push(entryPath);
    }
  }

  return files;
};

describe("native browser dialogs", () => {
  it.each([
    'alert("message")',
    'confirm("question")',
    'prompt("value")',
    'window.confirm("question")',
    'globalThis.alert("message")',
    'self["prompt"]("value")',
    'window?.confirm?.("question")',
    '(confirm)("question")',
  ])("detects native calls: %s", (source) => {
    expect(usesNativeDialog(source)).toBe(true);
  });

  it.each([
    "removal.actions.confirm(selection)",
    "removal.actions . confirm(selection)",
    'dialog["confirm"](selection)',
    "confirmRemoval(selection)",
    '// window.confirm("comment")',
    'const copy = "confirm(question)";',
    "<ConfirmDialog onConfirm={() => actions.confirm(selection)} />",
  ])(
    "does not confuse custom methods or text with native dialogs: %s",
    (source) => {
      expect(usesNativeDialog(source)).toBe(false);
    },
  );

  it("are not used in web production source", () => {
    const offenders = collectSourceFiles(sourceRoot).filter((filePath) =>
      usesNativeDialog(readFileSync(filePath, "utf8")),
    );

    expect(offenders.map((filePath) => relative(sourceRoot, filePath))).toEqual(
      [],
    );
  });

  it("keeps custom modal dialogs on the shared focus-management behavior", () => {
    const offenders = collectSourceFiles(sourceRoot).filter((filePath) => {
      const source = readFileSync(filePath, "utf8");
      return (
        customModalPattern.test(source) && !source.includes("useModalFocus")
      );
    });

    expect(offenders.map((filePath) => relative(sourceRoot, filePath))).toEqual(
      [],
    );
  });
});
