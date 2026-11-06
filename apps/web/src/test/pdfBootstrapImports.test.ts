import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sourceRoot = path.join(root, "src");

/** Development ESM evaluates all runtime barrel exports; production tree shaking
 * alone cannot protect the native WebView's development startup graph. */
function runtimeImports(entries: string[]) {
  const compilerOptions: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    allowJs: true,
  };
  // A traversal shares resolution policy. Reuse TypeScript's package/path cache
  // instead of repeating filesystem probes for every import in the same graph.
  const resolutionCache = ts.createModuleResolutionCache(
    sourceRoot,
    (file) => (ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase()),
    compilerOptions,
  );
  const seen = new Set<string>();
  const visit = (filename: string) => {
    filename = realpathSync(filename).replaceAll("\\", "/");
    if (seen.has(filename) || filename.includes("/node_modules/")) return;
    seen.add(filename);
    const source = ts.createSourceFile(
      filename,
      readFileSync(filename, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement)
      )
        continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      if (ts.isExportDeclaration(statement) && statement.isTypeOnly) continue;
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.isTypeOnly) continue;
        if (
          clause &&
          !clause.name &&
          clause.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.every((element) => element.isTypeOnly)
        )
          continue;
      }
      const resolved = ts.resolveModuleName(
        specifier.text,
        filename,
        compilerOptions,
        ts.sys,
        resolutionCache,
      ).resolvedModule?.resolvedFileName;
      if (
        resolved &&
        !resolved.endsWith(".d.ts") &&
        /\.[cm]?[jt]sx?$/.test(resolved)
      )
        visit(resolved);
    }
  };
  entries.forEach(visit);
  return [...seen];
}

describe("native PDF startup imports", () => {
  it("does not evaluate the shared root barrel or unrelated feature hooks", () => {
    const files = runtimeImports([
      path.join(sourceRoot, "main.tsx"),
      path.join(sourceRoot, "views/pdf/NativePdfReaderApp.tsx"),
    ]);
    expect(
      files.some((file) => file.endsWith("/utils/pdfReaderSession.ts")),
    ).toBe(true);
    expect(
      files.filter(
        (file) =>
          file.endsWith("/shared/src/index.ts") ||
          file.endsWith("/i18n/src/catalogs.ts") ||
          file.includes("/i18n/src/generated/catalogs/") ||
          /\/hooks\/(?:usePodcast|useVoicePractice|useSentenceStudy|useWordExplainer)/.test(
            file,
          ),
      ),
    ).toEqual([]);
  });
});
