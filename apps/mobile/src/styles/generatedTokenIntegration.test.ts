import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readProjectFile = (path: string) =>
  readFileSync(join(process.cwd(), path), "utf8");

describe("generated token integration", () => {
  it("loads generated CSS before Tailwind directives", () => {
    const source = readProjectFile("global.css");
    const generatedImportIndex = source.indexOf(
      '@import "@noquitlingo/ui-tokens/generated/css/variables.css"',
    );
    const tailwindBaseIndex = source.indexOf("@tailwind base");

    expect(generatedImportIndex).toBeGreaterThanOrEqual(0);
    expect(generatedImportIndex).toBeLessThan(tailwindBaseIndex);
  });

  it("composes NativeWind and generated Tailwind presets", () => {
    const source = readProjectFile("tailwind.config.js");

    expect(source).toContain('require("nativewind/preset")');
    expect(source).toContain(
      'require("@noquitlingo/ui-tokens/generated/nativewind/preset")',
    );
    expect(source).not.toContain("Merriweather");
    expect(source).not.toContain("Inter");
  });

  it("adapts generated RN and NativeWind token outputs", () => {
    const tokenSource = readProjectFile("src/styles/tokens.ts");
    const fallbackSource = readProjectFile("src/styles/nativeWindFallbacks.ts");
    const generatedFallbackSource = readProjectFile(
      "../../packages/ui-tokens/generated/nativewind/fallbacks.js",
    );

    expect(tokenSource).toContain("@noquitlingo/ui-tokens/generated/rn");
    expect(fallbackSource).toContain(
      "@noquitlingo/ui-tokens/generated/nativewind/fallbacks",
    );
    expect(fallbackSource).toContain("StyleSheet.create");
    expect(generatedFallbackSource).not.toContain("StyleSheet.create");
  });

  it("uses generated RN shadows on source-adjacent card surfaces", () => {
    const files = [
      "src/features/settings/SettingsStorySurfaces.tsx",
      "src/features/podcast/PodcastCards.tsx",
    ];

    for (const file of files) {
      const source = readProjectFile(file);
      expect(source).toContain("shadows.soft");
      expect(source).not.toMatch(/shadowColor:\s*colors\.text\.primary/);
    }

    const podcastHomeSource = readProjectFile(
      "src/features/podcast/screens/PodcastHomeScreen.tsx",
    );
    expect(podcastHomeSource).not.toContain("shadowSoft");
  });

  it("keeps mobile statistics surfaces shadow-free", () => {
    for (const file of [
      "app/(tabs)/stats.tsx",
      "src/features/performance/components/PerformanceWidgets.tsx",
    ]) {
      const source = readProjectFile(file);
      expect(source).not.toMatch(
        /shadows\.|shadow(?:Color|Offset|Opacity|Radius)|elevation\s*:|shadow-/,
      );
    }
  });
});
