import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  buildGeneratedFiles,
  loadTokenModel,
  validateTokenRoot,
} from "../token-utils.mjs";

test("ui-tokens package exposes token validation scripts", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );

  assert.equal(
    packageJson.scripts["tokens:validate"],
    "node ./scripts/validate.mjs",
  );
  assert.equal(packageJson.scripts["tokens:build"], "node ./scripts/build.mjs");
  assert.equal(
    packageJson.scripts["tokens:check-generated"],
    "node ./scripts/check-generated.mjs",
  );
  assert.match(packageJson.scripts.lint, /tokens:validate/);
  assert.match(packageJson.scripts.lint, /tokens:check-generated/);
});

test("ui-tokens package exposes generated entrypoints", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );

  assert.equal(packageJson.main, "./generated/js/index.js");
  assert.equal(packageJson.types, "./generated/js/index.d.ts");
  assert.equal(packageJson.exports["."].import, "./generated/js/index.js");
  assert.equal(packageJson.exports["."].types, "./generated/js/index.d.ts");
  assert.equal(
    packageJson.exports["./generated/css"],
    "./generated/css/variables.css",
  );
  assert.equal(
    packageJson.exports["./generated/css/variables.rgb.css"],
    "./generated/css/variables.rgb.css",
  );
  assert.equal(
    packageJson.exports["./generated/tailwind/preset"].require,
    "./generated/tailwind/preset.cjs",
  );
  assert.equal(
    packageJson.exports["./generated/tailwind/preset.mjs"].import,
    "./generated/tailwind/preset.mjs",
  );
  assert.equal(
    packageJson.exports["./generated/ts"].import,
    "./generated/ts/tokens.js",
  );
  assert.equal(
    packageJson.exports["./generated/ts/token-paths"].import,
    "./generated/ts/token-paths.js",
  );
  assert.equal(
    packageJson.exports["./generated/rn"].import,
    "./generated/rn/index.js",
  );
  assert.equal(
    packageJson.exports["./generated/rn/status"].import,
    "./generated/rn/status.js",
  );
  assert.equal(
    packageJson.exports["./generated/rn/shadows"].import,
    "./generated/rn/shadows.js",
  );
  assert.equal(
    packageJson.exports["./generated/nativewind/fallbacks"].import,
    "./generated/nativewind/fallbacks.js",
  );
  assert.equal(
    packageJson.exports["./generated/nativewind/preset"].require,
    "./generated/nativewind/preset.cjs",
  );
  assert.equal(
    packageJson.exports["./generated/nativewind/preset.mjs"].import,
    "./generated/nativewind/preset.mjs",
  );
  assert.equal(
    packageJson.exports["./generated/docs/tokens.manifest.json"],
    "./generated/docs/tokens.manifest.json",
  );
});

test("root package exposes design-token guard scripts", async () => {
  const packageJson = JSON.parse(
    await readFile(
      new URL("../../../../package.json", import.meta.url),
      "utf8",
    ),
  );

  assert.equal(
    packageJson.scripts["tokens:validate"],
    "pnpm --filter @lumoralingo/ui-tokens tokens:validate",
  );
  assert.equal(
    packageJson.scripts["tokens:check-generated"],
    "pnpm --filter @lumoralingo/ui-tokens tokens:check-generated",
  );
  assert.equal(
    packageJson.scripts["tokens:build"],
    "pnpm --filter @lumoralingo/ui-tokens tokens:build",
  );
  assert.match(packageJson.scripts["test:ci"], /lint:design-system/);
  assert.match(packageJson.scripts["lint:design-system"], /tokens:validate/);
  assert.match(
    packageJson.scripts["lint:design-system"],
    /ui-tokens test:tokens/,
  );
  assert.match(
    packageJson.scripts["lint:design-system"],
    /tokens:check-generated/,
  );
  assert.match(
    packageJson.scripts["lint:design-system"],
    /@lumoralingo\/web lint:colors/,
  );
  assert.match(
    packageJson.scripts["lint:design-system"],
    /@lumoralingo\/mobile lint:styles/,
  );
});

test("ui-tokens turbo lint depends on validation and freshness", async () => {
  const turboJson = JSON.parse(
    await readFile(new URL("../../turbo.json", import.meta.url), "utf8"),
  );

  assert.deepEqual(turboJson.tasks.lint.dependsOn, [
    "tokens:validate",
    "tokens:check-generated",
  ]);
});

test("ui-tokens package includes Style Dictionary pipeline files", async () => {
  const requiredConfigFiles = [
    "config/style-dictionary.config.mjs",
    "config/transforms/rgb-triplet.mjs",
    "config/transforms/rn-number.mjs",
    "config/transforms/rn-shadow.mjs",
    "config/formats/css-variables.mjs",
    "config/formats/tailwind-preset.mjs",
    "config/formats/rn-tokens.mjs",
  ];

  for (const file of requiredConfigFiles) {
    const source = await readFile(new URL(`../../${file}`, import.meta.url), "utf8");
    assert.match(source, /export/);
  }
});

test("custom token generator shares Style Dictionary transform helpers", async () => {
  const tokenUtilsSource = await readFile(
    new URL("../token-utils.mjs", import.meta.url),
    "utf8",
  );

  assert.match(tokenUtilsSource, /config\/transforms\/rgb-triplet\.mjs/);
  assert.match(tokenUtilsSource, /config\/transforms\/rn-shadow\.mjs/);
  assert.doesNotMatch(tokenUtilsSource, /function hexToRgbTriplet/);
  assert.doesNotMatch(tokenUtilsSource, /function toRnShadowObject/);
});

test("Style Dictionary config wires token sources to generated platforms", async () => {
  const { default: styleDictionaryConfig } = await import(
    new URL("../../config/style-dictionary.config.mjs", import.meta.url)
  );

  assert.deepEqual(styleDictionaryConfig.source, [
    "tokens/primitive/**/*.json",
    "tokens/semantic/**/*.json",
    "tokens/component/**/*.json",
  ]);
  assert.ok(Object.keys(styleDictionaryConfig.platforms).length > 0);
  assert.ok(styleDictionaryConfig.platforms.css.files.length > 0);
  assert.ok(styleDictionaryConfig.platforms.rn.files.length > 0);
  assert.ok(styleDictionaryConfig.platforms.tailwind.files.length > 0);
});

test("token validation rejects platform token files", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "platform", "web.json"), {
    color: { bg: { base: token("#ffffff", "color") } },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /tokens\/platform is not allowed/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects unexpected token directories", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "experimental", "color.json"), {
    color: { experimental: { brand: token("#123456", "color") } },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /unexpected token directories/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation requires component colors to alias semantic tokens", async () => {
  const root = await createFixtureTokenRoot({ componentCardValue: "#ffffff" });

  await assert.rejects(
    () => validateTokenRoot(root),
    /component color tokens must alias semantic tokens/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation requires semantic color tokens to alias primitives", async () => {
  const root = await createFixtureTokenRoot({
    semanticSuccessValue: "#2e7d32",
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /semantic tokens must alias primitive tokens/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects semantic color aliases to semantic tokens", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "semantic", "semantic-alias.json"), {
    color: {
      text: {
        secondary: token("{color.text.primary}", "color"),
      },
    },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /semantic tokens must alias primitive tokens/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects rem dimensions for RN outputs", async () => {
  const root = await createFixtureTokenRoot({ spacingValue: "1rem" });

  await assert.rejects(
    () => validateTokenRoot(root),
    /RN numeric tokens do not support rem values/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects CSS string shadow tokens", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "primitive", "effect.json"), {
    effect: {
      shadow: {
        card: token("0 12px 36px rgba(0, 0, 0, 0.12)", "shadow"),
      },
    },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /shadow tokens must use structured object values/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects expired migration allowlist entries", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "token-migration-allowlist.json"), {
    version: 1,
    expiresAfter: "2020-01-01",
    entries: [],
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /token migration allowlist expired/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects malformed migration allowlist entries", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "token-migration-allowlist.json"), {
    version: 1,
    expiresAfter: "2099-01-01",
    entries: [
      {
        path: "src/features/player/Panel.tsx",
        pattern: "alpha-utility",
        reason: "existing fixture debt",
        removeBy: "2099-01-01",
      },
    ],
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /token migration allowlist entry missing owner/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token loading rejects duplicate token paths", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "semantic", "duplicate.json"), {
    color: {
      bg: {
        base: token("{color.core.white}", "color"),
      },
    },
  });

  await assert.rejects(
    () => loadTokenModel(root),
    /Duplicate token path: color\.bg\.base/,
  );

  await rm(root, { recursive: true, force: true });
});

test("generated files include web, tailwind, rn, nativewind, and docs outputs", async () => {
  const model = await loadTokenModel();
  const generatedFiles = buildGeneratedFiles(model);

  assert.equal(
    model.tokens.some((entry) => entry.source.includes("legacy")),
    false,
  );
  const shadowToken = model.tokens.find(
    (token) => token.path.join(".") === "shadow.card",
  );
  assert.equal(typeof shadowToken.resolvedValue, "object");
  const requiredSurfacePaths = [
    "component.surfaceStyles.appRoot.background",
    "component.surfaceStyles.page.background",
    "component.surfaceStyles.pageBackground.background",
    "component.surfaceStyles.card.background",
    "component.surfaceStyles.card.border",
    "component.surfaceStyles.input.background",
    "component.surfaceStyles.headerBorder.borderBottom",
  ];
  for (const path of requiredSurfacePaths) {
    assert.ok(
      model.tokens.some((token) => token.path.join(".") === path),
      path,
    );
  }
  const tokenUtilsSource = await readFile(
    new URL("../token-utils.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    tokenUtilsSource,
    /buildComponentStyleObject\(model, "component\.surfaceStyles"\)/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /:root, \[data-theme="light"\]/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /--color-bg-base: #f4f5f7;/,
  );
  assert.match(
    generatedFiles.get("css/variables.rgb.css"),
    /--color-bg-base-rgb: 244 245 247;/,
  );
  assert.match(
    generatedFiles.get("tailwind/preset.cjs"),
    /rgb\(var\(--color-bg-base-rgb\) \/ <alpha-value>\)/,
  );
  assert.match(
    generatedFiles.get("tailwind/preset.cjs"),
    /rgb\(var\(--color-light-surface-rgb\) \/ <alpha-value>\)/,
  );
  assert.match(generatedFiles.get("tailwind/preset.mjs"), /export default/);
  assert.match(
    generatedFiles.get("tailwind/preset.d.ts"),
    /export default preset/,
  );
  assert.doesNotMatch(
    generatedFiles.get("tailwind/preset.d.ts"),
    /export = preset/,
  );
  assert.match(generatedFiles.get("ts/tokens.js"), /export const tokens/);
  assert.match(
    generatedFiles.get("ts/token-paths.js"),
    /export const tokenPaths/,
  );
  assert.match(generatedFiles.get("rn/index.js"), /colorTokens/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /blackRgb/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /whiteRgb/);
  assert.match(generatedFiles.get("rn/index.js"), /highlightBg/);
  assert.match(generatedFiles.get("rn/index.js"), /infoContainer/);
  assert.match(generatedFiles.get("rn/status.js"), /statusStyles/);
  assert.match(generatedFiles.get("rn/surfaces.js"), /surfaceStyles/);
  assert.match(generatedFiles.get("rn/shadows.js"), /shadowTokens/);
  assert.match(generatedFiles.get("rn/shadows.js"), /shadowColor/);
  assert.doesNotMatch(generatedFiles.get("rn/shadows.js"), /var\(--/);
  assert.doesNotMatch(
    generatedFiles.get("nativewind/index.js"),
    /StyleSheet\.create/,
  );
  assert.match(
    generatedFiles.get("nativewind/fallbacks.js"),
    /nativeWindFallbackObjects/,
  );
  assert.match(
    generatedFiles.get("nativewind/fallbacks.d.ts"),
    /NativeWindFallbackStyle/,
  );
  assert.doesNotMatch(
    generatedFiles.get("nativewind/fallbacks.d.ts"),
    /Record<string, Record<string, string>>/,
  );
  assert.doesNotMatch(
    generatedFiles.get("nativewind/fallbacks.js"),
    /StyleSheet\.create/,
  );
  assert.match(generatedFiles.get("nativewind/preset.cjs"), /Merriweather/);
  assert.doesNotMatch(
    generatedFiles.get("nativewind/preset.cjs"),
    /Avenir Next/,
  );
  assert.match(generatedFiles.get("nativewind/preset.mjs"), /export default/);
  assert.match(
    generatedFiles.get("nativewind/preset.d.ts"),
    /export default preset/,
  );
  assert.match(generatedFiles.get("docs/tokens.manifest.json"), /generatedAt/);
  const docsRows = JSON.parse(generatedFiles.get("docs/tokens.table.json"));
  const docsRow = docsRows[0];
  for (const field of [
    "tokenPath",
    "layer",
    "type",
    "canonicalValue",
    "resolvedValue",
    "webValue",
    "rnValue",
    "webCssVar",
    "webRgbVar",
    "source",
    "extensions",
    "generatedOutputs",
    "status",
  ]) {
    assert.ok(Object.hasOwn(docsRow, field), field);
  }
  const manifest = JSON.parse(generatedFiles.get("docs/tokens.manifest.json"));
  for (const field of [
    "generatedAt",
    "tokenCount",
    "sources",
    "outputs",
    "legacyExcluded",
    "editableRoots",
  ]) {
    assert.ok(Object.hasOwn(manifest, field), field);
  }
  assert.doesNotMatch(
    generatedFiles.get("docs/tokens.table.json"),
    /cyber-noir/,
  );
});

function token($value, $type = "color") {
  return { $value, $type };
}

async function createFixtureTokenRoot(options = {}) {
  const root = await mkdtemp(join(tmpdir(), "lumoralingo-ui-tokens-"));
  const componentCardValue = options.componentCardValue ?? "{color.bg.base}";
  const semanticSuccessValue =
    options.semanticSuccessValue ?? "{color.core.black}";
  const spacingValue = options.spacingValue ?? "4px";

  await writeJson(join(root, "tokens", "primitive", "color.json"), {
    color: {
      core: {
        white: token("#ffffff", "color"),
        black: token("#000000", "color"),
      },
    },
  });
  await writeJson(join(root, "tokens", "semantic", "color.json"), {
    color: {
      bg: {
        base: token("{color.core.white}", "color"),
      },
      text: {
        primary: token("{color.core.black}", "color"),
      },
      accent: {
        primary: token("{color.core.black}", "color"),
      },
      semantic: {
        success: token(semanticSuccessValue, "color"),
      },
    },
  });
  await writeJson(join(root, "tokens", "primitive", "spacing.json"), {
    spacing: { 1: token(spacingValue, "dimension") },
  });
  await writeJson(join(root, "tokens", "component", "surface.json"), {
    component: {
      surface: {
        card: token(componentCardValue, "color"),
      },
    },
  });

  return root;
}

async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}
