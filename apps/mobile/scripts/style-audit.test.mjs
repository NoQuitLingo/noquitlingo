import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { auditStyles } from "./style-audit.mjs";

const tempRoots = [];

function createFixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-style-audit-"));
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

describe("style-audit", () => {
  it("rejects alpha utilities in strict native reading files", () => {
    const root = createFixture({
      "src/features/reading/native/NativeSentence.tsx":
        'export const cls = "bg-accent-primary/10";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/reading/native/NativeSentence.tsx: found 1 bg/border alpha utility classes in strict file",
    );
  });

  it("warns about high-risk player alpha utilities without failing", () => {
    const root = createFixture({
      "src/features/player/Panel.tsx":
        'export const cls = "bg-accent-primary/10 border-accent-primary/30";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
    expect(result.warnings).toContain(
      "src/features/player/Panel.tsx: found 2 bg/border alpha utility classes in high-risk surface; prefer StyleSheet or nativeWindFallbacks",
    );
  });
});
