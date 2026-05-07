import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { auditRoutes } from "./route-audit.mjs";

const tempRoots = [];

function createFixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-route-audit-"));
  tempRoots.push(root);

  for (const [relPath, contents] of Object.entries(files)) {
    const absPath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, contents, "utf8");
  }

  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("route-audit", () => {
  it("rejects test files inside Expo Router app routes", () => {
    const root = createFixture({
      "app/(tabs)/stats.test.tsx": "import { expect } from 'vitest';",
    });

    const result = auditRoutes({ root });

    expect(result.errors).toContain(
      "app/(tabs)/stats.test.tsx: test files must live outside app/ because Expo Router loads app/ as routes",
    );
  });

  it("rejects Vitest imports inside app routes", () => {
    const root = createFixture({
      "app/(tabs)/stats.tsx": "import { describe } from 'vitest';",
    });

    const result = auditRoutes({ root });

    expect(result.errors).toContain(
      "app/(tabs)/stats.tsx: do not import vitest from route files",
    );
  });

  it("allows normal route files and tests under src", () => {
    const root = createFixture({
      "app/(tabs)/stats.tsx": "export { default } from '../../src/features/performance/screens/StatsScreen';",
      "src/features/performance/stats-screen.test.tsx": "import { expect } from 'vitest';",
    });

    const result = auditRoutes({ root });

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("reports large route files without failing the audit", () => {
    const root = createFixture({
      "app/reading/[id].tsx": Array.from(
        { length: 501 },
        (_, index) => `const line${index} = ${index};`,
      ).join("\n"),
    });

    const result = auditRoutes({ root });

    expect(result.errors).toEqual([]);
    expect(result.warnings).toContain(
      "app/reading/[id].tsx: route file has 501 lines; keep app/ thin and move screen logic under src/features/",
    );
  });

  it("rejects Stack.Screen names without matching routes", () => {
    const root = createFixture({
      "app/_layout.tsx": '<Stack><Stack.Screen name="comic" /></Stack>',
      "app/comic/index.tsx": "export default function ComicIndex() { return null; }",
      "app/comic/[itemId].tsx": "export default function ComicItem() { return null; }",
    });

    const result = auditRoutes({ root });

    expect(result.errors).toContain(
      'app/_layout.tsx: Stack.Screen name "comic" does not match an app route file or nested layout',
    );
  });
});
