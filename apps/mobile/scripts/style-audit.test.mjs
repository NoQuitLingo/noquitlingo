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
        'export const cls = "bg-action-primary-bg/10";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/reading/native/NativeSentence.tsx: found 1 bg/border alpha utility classes in strict file",
    );
  });

  it("rejects high-risk player alpha utilities without a bypass", () => {
    const root = createFixture({
      "src/features/player/Panel.tsx":
        'export const cls = "bg-action-primary-bg/10 border-action-primary-bg/30";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/player/Panel.tsx: found 2 bg/border alpha utility classes in high-risk surface; use an explicit RN StyleSheet or nativeWindFallbacks",
    );
  });

  it("ignores a retired allowlist file instead of using it as a bypass", () => {
    const root = createFixture({
      "token-migration-allowlist.json": JSON.stringify({
        version: 1,
        entries: [
          {
            path: "src/features/player/Panel.tsx",
            pattern: "alpha-utility",
          },
          {
            path: "src/features/nav/LegacyCard.tsx",
            pattern: "hardcoded-color",
            allowedCount: 1,
          },
        ],
      }),
      "src/features/player/Panel.tsx":
        'export const cls = "bg-action-primary-bg/10";',
      "src/features/nav/LegacyCard.tsx": 'export const color = "#123456";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/player/Panel.tsx: found 1 bg/border alpha utility classes in high-risk surface; use an explicit RN StyleSheet or nativeWindFallbacks",
    );
    expect(result.errors).toContain(
      "src/features/nav/LegacyCard.tsx: found 1 hardcoded color literal(s); use generated semantic/component ui-tokens or approved style wrappers",
    );
  });

  it("rejects hardcoded color literals in production files", () => {
    const root = createFixture({
      "src/features/nav/NewCard.tsx": 'export const color = "#123456";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/features/nav/NewCard.tsx: found 1 hardcoded color literal(s); use generated semantic/component ui-tokens or approved style wrappers",
    );
    expect(result.hardColorReport).toEqual([
      { file: "src/features/nav/NewCard.tsx", count: 1 },
    ]);
    expect(result.testHardColorReport).toEqual([]);
  });

  it("reports independent test color expectations without rejecting them", () => {
    const root = createFixture({
      "src/features/nav/NewCard.jest.test.tsx":
        'expect(color).toBe("#123456");',
      "src/features/nav/NewCard.spec.ts":
        'expect(color).toBe("rgba(1, 2, 3, 0.4)");',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
    expect(result.hardColorReport).toEqual([]);
    expect(result.testHardColorReport).toEqual(
      expect.arrayContaining([
        { file: "src/features/nav/NewCard.jest.test.tsx", count: 1 },
        { file: "src/features/nav/NewCard.spec.ts", count: 1 },
      ]),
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
        'export const cls = "bg-surface-card text-text-primary border-border-default bg-action-primary-bg text-category-sentenceStudy-fg";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
  });

  it("rejects decorative sparkle icons in favor of semantic icons", () => {
    const root = createFixture({
      "src/components/Action.tsx":
        'import { Sparkles, WandSparkles } from "lucide-react-native";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/components/Action.tsx: found 2 prohibited sparkle icon reference(s); choose a semantic icon for the action or content",
    );
  });

  it("allows the original organizer wand but still rejects decorative sparkles", () => {
    const organizerPath =
      "src/features/sources/screens/LibraryCollectionOrganizerSurface.tsx";
    const root = createFixture({
      [organizerPath]: 'import { WandSparkles } from "lucide-react-native";',
      "src/features/sources/screens/LibraryCollectionOrganizer.jest.test.tsx":
        'jest.mock("lucide-react-native", () => ({ WandSparkles: () => null }));',
    });

    expect(auditStyles({ root }).errors).toEqual([]);

    fs.writeFileSync(
      path.join(root, organizerPath),
      'import { Sparkles, WandSparkles } from "lucide-react-native";',
    );
    expect(auditStyles({ root }).errors).toEqual([
      `${organizerPath}: found 1 prohibited sparkle icon reference(s); choose a semantic icon for the action or content`,
    ]);
  });

  it("rejects direct generated token imports outside style wrappers", () => {
    const root = createFixture({
      "src/components/Card.tsx":
        'import { colorTokens } from "@noquitlingo/ui-tokens/generated/rn";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/components/Card.tsx: found 1 direct generated token import(s); use approved style wrappers instead",
    );
  });

  it("rejects imports of static default-theme style aliases", () => {
    const root = createFixture({
      "src/components/Card.tsx":
        'import { colorTokens } from "../styles/tokens"; import { surfaceStyles } from "../styles/surfaces";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/components/Card.tsx: found 2 default-theme style alias import(s); use useMobileTheme, useThemedStyles, or an explicit *ByTheme map",
    );
  });

  it("allows explicit theme maps from style wrappers", () => {
    const root = createFixture({
      "src/components/Card.test.tsx":
        'import { colorTokensByTheme } from "../styles/tokens"; import { surfaceStylesByTheme } from "../styles/surfaces";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
  });

  it("allows direct generated token imports in approved style wrappers", () => {
    const root = createFixture({
      "src/styles/tokens.ts":
        'export { colorTokens } from "@noquitlingo/ui-tokens/generated/rn";',
      "src/storybook/foundations/Tokens.stories.tsx":
        'import { shadowTokens } from "@noquitlingo/ui-tokens/generated/rn/shadows";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toEqual([]);
  });

  it("rejects direct primitive and engineering token references in product UI", () => {
    const root = createFixture({
      "src/components/Card.tsx":
        'export const a = primitiveColorTokens.core.black; export const b = "--engineering-rn-surfaceStyles-card-background"; export const c = "--color-palette-accent-primary";',
    });

    const result = auditStyles({ root });

    expect(result.errors).toContain(
      "src/components/Card.tsx: found 2 direct primitive token reference(s); product UI must use semantic/component tokens",
    );
    expect(result.errors).toContain(
      "src/components/Card.tsx: found 1 direct engineering token reference(s); use approved wrappers instead",
    );
  });
});
