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

  it("rejects high-risk player alpha utilities unless allowlisted", () => {
    const root = createFixture({
      "src/features/player/Panel.tsx":
        'export const cls = "bg-accent-primary/10 border-accent-primary/30";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/player/Panel.tsx: found 2 bg/border alpha utility classes in high-risk surface; add nativeWindFallbacks or allowlist existing debt",
    );
  });

  it("allows existing high-risk alpha utilities when migration allowlisted", () => {
    const root = createFixture({
      "token-migration-allowlist.json": JSON.stringify({
        version: 1,
        expiresAfter: "2099-01-01",
        entries: [
          {
            path: "src/features/player/Panel.tsx",
            pattern: "alpha-utility",
            reason: "existing fixture debt",
            owner: "test",
            removeBy: "2099-01-01",
          },
        ],
      }),
      "src/features/player/Panel.tsx":
        'export const cls = "bg-accent-primary/10 border-accent-primary/30";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
  });

  it("rejects hardcoded color literals unless allowlisted", () => {
    const root = createFixture({
      "src/features/nav/NewCard.tsx": 'export const color = "#123456";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/nav/NewCard.tsx: found 1 hardcoded color literal(s); use generated ui-tokens or add time-boxed migration allowlist",
    );
  });

  it("allows hardcoded color literals up to the migration allowlist count", () => {
    const root = createFixture({
      "token-migration-allowlist.json": JSON.stringify({
        version: 1,
        expiresAfter: "2099-01-01",
        entries: [
          {
            path: "src/features/nav/LegacyCard.tsx",
            pattern: "hardcoded-color",
            allowedCount: 1,
            reason: "existing fixture debt",
            owner: "test",
            removeBy: "2099-01-01",
          },
        ],
      }),
      "src/features/nav/LegacyCard.tsx": 'export const color = "#123456";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
  });

  it("rejects hardcoded color literals above the migration allowlist count", () => {
    const root = createFixture({
      "token-migration-allowlist.json": JSON.stringify({
        version: 1,
        expiresAfter: "2099-01-01",
        entries: [
          {
            path: "src/features/nav/LegacyCard.tsx",
            pattern: "hardcoded-color",
            allowedCount: 1,
            reason: "existing fixture debt",
            owner: "test",
            removeBy: "2099-01-01",
          },
        ],
      }),
      "src/features/nav/LegacyCard.tsx":
        'export const color = "#123456"; export const other = "rgba(1, 2, 3, 0.4)";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/nav/LegacyCard.tsx: found 2 hardcoded color literal(s), allowlist permits 1; migrate new literals to generated ui-tokens",
    );
  });

  it("rejects named NativeWind palette color utilities in product UI", () => {
    const root = createFixture({
      "src/components/ImageLightbox.tsx":
        'export const cls = "bg-black text-white border-white/10 bg-red-500";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/components/ImageLightbox.tsx: found 4 named palette color utility class(es); use generated ui-tokens, colorTokens, or nativeWindFallbacks",
    );
  });

  it("allows semantic design-token utility classes", () => {
    const root = createFixture({
      "src/components/SemanticCard.tsx":
        'export const cls = "bg-bg-surface text-text-primary border-border-default bg-accent-primary text-category-blue";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
  });
});
