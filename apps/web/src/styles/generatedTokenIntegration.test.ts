import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readProjectFile = (path: string) =>
  readFileSync(join(process.cwd(), path), "utf8");

describe("generated token integration", () => {
  it("loads generated CSS before app CSS", () => {
    const source = readProjectFile("src/main.tsx");
    const generatedImportIndex = source.indexOf(
      'import "@noquitlingo/ui-tokens/generated/css"',
    );
    const appCssImportIndex = source.indexOf('import "./index.css"');

    expect(generatedImportIndex).toBeGreaterThanOrEqual(0);
    expect(generatedImportIndex).toBeLessThan(appCssImportIndex);
  });

  it("does not keep a local CSS token registry", () => {
    const source = readProjectFile("src/index.css");

    expect(source).not.toMatch(/:root\s*\{[\s\S]*--color-/);
  });

  it("uses the generated Tailwind preset without local token scales", () => {
    const source = readProjectFile("tailwind.config.js");

    expect(source).toContain(
      "@noquitlingo/ui-tokens/generated/tailwind/preset",
    );
    expect(source).not.toMatch(/colors\s*:/);
    expect(source).not.toMatch(/fontFamily\s*:/);
    expect(source).not.toMatch(/boxShadow\s*:/);
  });

  it("derives PWA manifest colors from generated tokens", () => {
    const source = readProjectFile("vite.config.js");
    const legacyDark = `#${"0f0f0f"}`;

    expect(source).toContain("@noquitlingo/ui-tokens/generated/ts");
    expect(source).toContain("resolveTokenColor");
    expect(source).not.toContain(`theme_color: "${legacyDark}"`);
    expect(source).not.toContain(`background_color: "${legacyDark}"`);
  });
});
