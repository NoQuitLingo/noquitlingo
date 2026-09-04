import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const mobileRoot = join(import.meta.dirname, "../../..");
const rendererPath = "src/components/ui/NativeDialogRenderer.tsx";
const consoleTestSetupPath = "src/test/setupRntl.ts";

function collectSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(path);
    if (![".ts", ".tsx"].includes(extname(entry.name))) return [];
    if (/\.(?:jest\.)?test\.[^.]+$/.test(entry.name)) return [];
    return [path];
  });
}

describe("native dialog usage", () => {
  it("keeps direct React Native alerts inside the platform fallback", () => {
    const violations = ["app", "src"]
      .flatMap((root) => collectSourceFiles(join(mobileRoot, root)))
      .map((path) => ({
        path: relative(mobileRoot, path).replaceAll("\\", "/"),
        source: readFileSync(path, "utf8"),
      }))
      .filter(
        ({ path, source }) =>
          path !== rendererPath && /\bAlert\s*\.\s*alert\s*\(/.test(source),
      )
      .map(({ path }) => path);

    expect(violations).toEqual([]);
  });

  it("keeps product failures out of the development LogBox", () => {
    const violations = ["app", "src"]
      .flatMap((root) => collectSourceFiles(join(mobileRoot, root)))
      .map((path) => ({
        path: relative(mobileRoot, path).replaceAll("\\", "/"),
        source: readFileSync(path, "utf8"),
      }))
      .filter(
        ({ path, source }) =>
          path !== consoleTestSetupPath &&
          /\bconsole\s*\.\s*error\s*\(/.test(source),
      )
      .map(({ path }) => path);

    expect(violations).toEqual([]);
  });
});
