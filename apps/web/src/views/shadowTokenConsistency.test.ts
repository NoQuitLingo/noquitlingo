import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readSource = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

const expectNoLegacyShadows = (path: string) => {
  const source = readSource(path);
  expect(source).not.toMatch(/shadow-(?:sm|md|lg|xl|2xl)\b/);
};

describe("web shadow token consistency", () => {
  it("uses token shadows on source-adjacent card surfaces", () => {
    expectNoLegacyShadows("src/components/nav/NavNoHistoryTaskHero.tsx");
    expectNoLegacyShadows("src/components/performance/cards/Card.tsx");
    expectNoLegacyShadows("src/views/comic/ComicLibraryView.tsx");
    expectNoLegacyShadows("src/views/shared/coverActionStyles.ts");
  });

  it("uses token shadows in AppTopNav chrome", () => {
    const navSource = readSource("src/components/layout/AppTopNav.tsx");
    const titlebarSource = readSource(
      "src/components/layout/AppTitlebarChrome.tsx",
    );

    expect(navSource).not.toMatch(/shadow-(?:sm|md|lg|xl|2xl)\b/);
    expect(titlebarSource).not.toMatch(/shadow-(?:sm|md|lg|xl|2xl)\b/);
    expect(titlebarSource).toContain("shadow-soft");
    expect(navSource).toContain("shadow-float");
  });
});
