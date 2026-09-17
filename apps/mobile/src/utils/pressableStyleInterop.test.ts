import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const mobileRoot = join(__dirname, "..", "..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.[jt]sx$/.test(path) && !/\.(test|spec)\./.test(path)
      ? [path]
      : [];
  });
}

function unsafeStyles(source: string): number[] {
  const file = ts.createSourceFile(
    "control.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const nativePressables = new Set<string>();
  const callbacks = new Set<string>();
  const lines: number[] = [];
  const collect = (node: ts.Node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === "react-native"
    ) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const specifier of bindings.elements) {
          if ((specifier.propertyName ?? specifier.name).text === "Pressable") {
            nativePressables.add(specifier.name.text);
          }
        }
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer))
    )
      callbacks.add(node.name.text);
    if (ts.isFunctionDeclaration(node) && node.name)
      callbacks.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  collect(file);
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      nativePressables.has(node.tagName.getText(file))
    ) {
      for (const attribute of node.attributes.properties) {
        if (
          !ts.isJsxAttribute(attribute) ||
          attribute.name.getText(file) !== "style"
        )
          continue;
        const initializer = attribute.initializer;
        const value =
          initializer && ts.isJsxExpression(initializer)
            ? initializer.expression
            : undefined;
        if (
          value &&
          (ts.isArrowFunction(value) ||
            ts.isFunctionExpression(value) ||
            (ts.isIdentifier(value) && callbacks.has(value.text)))
        )
          lines.push(
            file.getLineAndCharacterOfPosition(attribute.getStart(file)).line +
              1,
          );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

it("detects inline and named callback styles, including aliased native imports", () => {
  expect(
    unsafeStyles(`
    import { Pressable as NativePressable } from "react-native";
    const feedback = ({ pressed }) => ({ opacity: pressed ? 0.5 : 1 });
    <NativePressable style={feedback} />;
    <NativePressable style={({ pressed }) => [{ height: 44 }]} />;
    <NativePressable style={{ height: 44 }} />;
  `),
  ).toEqual([4, 5]);
});

it("resolves press-state styles through StyledPressable before NativeWind", () => {
  const offenders = [join(mobileRoot, "app"), join(mobileRoot, "src")]
    .flatMap(sourceFiles)
    .flatMap((path) =>
      unsafeStyles(readFileSync(path, "utf8")).map(
        (line) => `${relative(mobileRoot, path).replace(/\\/g, "/")}:${line}`,
      ),
    );
  expect(
    offenders,
    "Use StyledPressable; NativeWind drops raw Pressable style callbacks",
  ).toEqual([]);
});
