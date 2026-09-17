import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  buildGeneratedFiles,
  loadTokenModel,
  validateTokenRoot,
} from "../token-utils.mjs";

test("ui-tokens package exposes complete token verification scripts", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );

  assert.equal(
    packageJson.scripts["test:tokens"],
    "node ../../scripts/run-node-tests.mjs scripts/__tests__/*.test.mjs",
  );
  assert.equal(packageJson.scripts.test, packageJson.scripts["test:tokens"]);
  assert.equal(
    packageJson.scripts["tokens:validate"],
    "node ./scripts/validate.mjs",
  );
  assert.equal(packageJson.scripts["tokens:build"], "node ./scripts/build.mjs");
  assert.equal(
    packageJson.scripts["tokens:check-generated"],
    "node ./scripts/check-generated.mjs",
  );
  assert.match(packageJson.scripts.lint, /validate\.mjs/);
  assert.match(packageJson.scripts.lint, /check-generated\.mjs/);
  assert.match(packageJson.scripts.lint, /check-color-usage\.mjs/);
  assert.doesNotMatch(packageJson.scripts.lint, /pnpm run/);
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
    packageJson.exports["./generated/nativewind/theme-vars"].import,
    "./generated/nativewind/theme-vars.js",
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
  assert.equal(packageJson.scripts.test, "node scripts/run-turbo-tests.mjs");
  assert.equal(packageJson.scripts["test:ci"], "node scripts/run-test-ci.mjs");
  assert.equal(
    packageJson.scripts["test:ci:full"],
    "node scripts/run-test-ci.mjs --full",
  );
  const testCiScript = await readFile(
    new URL("../../../../scripts/run-test-ci.mjs", import.meta.url),
    "utf8",
  );
  assert.match(testCiScript, /"test"/);
  assert.match(testCiScript, /"lint"/);
  assert.match(testCiScript, /--filter=@lumoralingo\/web/);
  assert.match(testCiScript, /--filter=@lumoralingo\/mobile/);
  assert.doesNotMatch(testCiScript, /lint:design-system/);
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
    /@lumoralingo\/ui-tokens lint:colors/,
  );
  assert.match(
    packageJson.scripts["lint:design-system"],
    /@lumoralingo\/mobile lint:styles/,
  );
});

test("ui-tokens turbo caches its complete package lint as one task", async () => {
  const turboJson = JSON.parse(
    await readFile(new URL("../../turbo.json", import.meta.url), "utf8"),
  );

  assert.deepEqual(turboJson.tasks.lint, { outputs: [] });
});

test("ui-tokens package includes Style Dictionary pipeline files", async () => {
  const requiredConfigFiles = [
    "config/themes.mjs",
    "config/style-dictionary.config.mjs",
    "config/transforms/rgb-triplet.mjs",
    "config/transforms/rn-number.mjs",
    "config/transforms/rn-shadow.mjs",
    "config/formats/css-variables.mjs",
    "config/formats/tailwind-preset.mjs",
    "config/formats/rn-tokens.mjs",
  ];

  for (const file of requiredConfigFiles) {
    const source = await readFile(
      new URL(`../../${file}`, import.meta.url),
      "utf8",
    );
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
    "tokens/engineering/**/*.json",
  ]);
  assert.ok(Object.keys(styleDictionaryConfig.platforms).length > 0);
  assert.ok(styleDictionaryConfig.platforms.css.files.length > 0);
  assert.ok(styleDictionaryConfig.platforms.rn.files.length > 0);
  assert.ok(styleDictionaryConfig.platforms.tailwind.files.length > 0);
});

test("component token sources cover reusable V2 component decisions", async () => {
  const componentDir = new URL("../../tokens/component/", import.meta.url);
  const componentFiles = new Set(await readdir(componentDir));

  for (const file of [
    "button.json",
    "card.json",
    "input.json",
    "badge.json",
    "reader.json",
    "podcast.json",
    "review.json",
    "transcript.json",
  ]) {
    assert.equal(componentFiles.has(file), true, file);
  }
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

test("token validation allows engineering token sources", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "engineering", "nativewind.json"), {
    engineering: {
      nativeWindFallbacks: {
        primarySoft: {
          backgroundColor: token("{color.action.primary.bg}", "color"),
        },
      },
    },
  });

  await assert.doesNotReject(() => validateTokenRoot(root));

  await rm(root, { recursive: true, force: true });
});

test("token loading inherits group-level com.lumoralingo extensions", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "engineering", "nativewind.json"), {
    engineering: {
      nativeWindFallbacks: {
        primarySoft: {
          $extensions: {
            "com.lumoralingo": {
              visibility: "engineering",
              opacity: 0.25,
            },
          },
          backgroundColor: token("{color.action.primary.bg}", "color"),
        },
      },
    },
  });

  const model = await loadTokenModel(root);
  const inheritedToken = model.tokens.find(
    (entry) =>
      entry.path.join(".") ===
      "engineering.nativeWindFallbacks.primarySoft.backgroundColor",
  );

  assert.equal(
    inheritedToken.extensions["com.lumoralingo"].visibility,
    "engineering",
  );
  assert.equal(inheritedToken.extensions["com.lumoralingo"].opacity, 0.25);

  await rm(root, { recursive: true, force: true });
});

test("leaf com.lumoralingo extensions override group-level metadata", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "engineering", "nativewind.json"), {
    engineering: {
      nativeWindFallbacks: {
        primarySoft: {
          $extensions: {
            "com.lumoralingo": {
              visibility: "engineering",
              opacity: 0.1,
            },
          },
          backgroundColor: {
            $value: "{color.action.primary.bg}",
            $type: "color",
            $extensions: {
              "com.lumoralingo": { opacity: 0.3 },
            },
          },
        },
      },
    },
  });

  const model = await loadTokenModel(root);
  const overriddenToken = model.tokens.find(
    (entry) =>
      entry.path.join(".") ===
      "engineering.nativeWindFallbacks.primarySoft.backgroundColor",
  );

  assert.equal(
    overriddenToken.extensions["com.lumoralingo"].visibility,
    "engineering",
  );
  assert.equal(overriddenToken.extensions["com.lumoralingo"].opacity, 0.3);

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

test("token validation rejects component aliases to primitive color ramps", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "primitive", "brand.json"), {
    color: {
      brand: {
        primary: {
          500: token("#111827", "color"),
        },
      },
    },
  });
  await writeJson(join(root, "tokens", "component", "surface.json"), {
    component: {
      surface: {
        card: token("{color.brand.primary.500}", "color"),
      },
    },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /component color tokens must alias semantic tokens/,
  );

  await rm(root, { recursive: true, force: true });
});

test("named themes resolve through semantic, component, and engineering aliases", async () => {
  const root = await createFixtureTokenRoot({
    semanticCanvasThemes: { dark: "{color.core.black}" },
    semanticCardThemes: { dark: "{color.core.black}" },
    semanticTextThemes: { dark: "{color.core.white}" },
  });
  await writeJson(join(root, "tokens", "engineering", "surface.json"), {
    engineering: {
      rn: {
        surfaceStyles: {
          card: {
            background: token("{color.surface.card}", "color"),
          },
        },
      },
    },
  });

  const model = await loadTokenModel(root);

  assert.deepEqual(model.themeIds, ["light", "dark"]);
  assert.equal(model.defaultThemeId, "light");
  assert.equal(
    model.tokens.find((entry) => entry.path.join(".") === "color.surface.card")
      ?.resolvedValues.dark,
    "#000000",
  );
  assert.equal(
    model.tokens.find(
      (entry) => entry.path.join(".") === "component.surface.card",
    )?.resolvedValues.dark,
    "#000000",
  );
  assert.equal(
    model.tokens.find(
      (entry) =>
        entry.path.join(".") === "engineering.rn.surfaceStyles.card.background",
    )?.resolvedValues.dark,
    "#000000",
  );
  await assert.doesNotReject(() => validateTokenRoot(root));

  await rm(root, { recursive: true, force: true });
});

test("token validation rejects unknown theme IDs", async () => {
  const root = await createFixtureTokenRoot({
    semanticCanvasThemes: { night: "{color.core.black}" },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /unknown theme ID "night"/,
  );

  await rm(root, { recursive: true, force: true });
});

test("semantic theme overrides must alias primitive tokens", async () => {
  const root = await createFixtureTokenRoot({
    semanticCanvasThemes: { dark: "#000000" },
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /semantic theme overrides must alias primitive tokens/,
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

test("token validation rejects a reintroduced migration allowlist", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "token-migration-allowlist.json"), {
    version: 1,
    entries: [],
  });

  await assert.rejects(
    () => validateTokenRoot(root),
    /token migration allowlists are retired/,
  );

  await rm(root, { recursive: true, force: true });
});

test("token loading rejects duplicate token paths", async () => {
  const root = await createFixtureTokenRoot();
  await writeJson(join(root, "tokens", "semantic", "duplicate.json"), {
    color: {
      surface: {
        canvas: token("{color.core.white}", "color"),
      },
    },
  });

  await assert.rejects(
    () => loadTokenModel(root),
    /Duplicate token path: color\.surface\.canvas/,
  );

  await rm(root, { recursive: true, force: true });
});

test("semantic neutral-facing colors alias the single neutral ramp", async () => {
  const model = await loadTokenModel();

  assert.equal(
    model.byName.has(["color", "palette", "slate", "50"].join(".")),
    false,
  );
  assert.equal(
    model.byName.get("color.surface.canvas")?.value,
    "{color.neutral.100}",
  );
  assert.equal(
    model.byName.get("color.surface.subtle")?.value,
    "{color.neutral.150}",
  );
  assert.equal(
    model.byName.get("color.surface.card")?.value,
    "{color.neutral.50}",
  );
  assert.equal(
    model.byName.get("color.surface.inverse")?.value,
    "{color.neutral.950}",
  );
  assert.equal(model.byName.get("color.neutral.1000")?.value, "#050505");
  assert.equal(
    model.byName.get("color.surface.mediaCanvas")?.value,
    "{color.neutral.1000}",
  );
  assert.equal(
    model.tokens.find(
      (token) => token.path.join(".") === "color.surface.mediaCanvas",
    )?.resolvedValue,
    "#050505",
  );
  assert.equal(
    model.byName.get("color.text.primary")?.value,
    "{color.neutral.900}",
  );
  assert.equal(
    model.byName.get("color.text.secondary")?.value,
    "{color.neutral.700}",
  );
  assert.equal(
    model.byName.get("color.text.muted")?.value,
    "{color.neutral.600}",
  );
  assert.equal(
    model.byName.get("color.border.default")?.value,
    "{color.neutral.250}",
  );
  assert.equal(
    model.byName.get("color.border.subtle")?.value,
    "{color.neutral.200}",
  );
  assert.equal(
    model.byName.get("color.border.hover")?.value,
    "{color.neutral.900}",
  );
});

test("semantic color taxonomy uses V2 namespaces", async () => {
  const model = await loadTokenModel();
  const paths = new Set(model.tokens.map((entry) => entry.path.join(".")));

  const removedNamespaces = [
    "bg",
    "accent",
    "semantic",
    "study",
    "chart",
    "neon",
  ];
  for (const path of paths) {
    for (const namespace of removedNamespaces) {
      assert.equal(path.startsWith(`color.${namespace}.`), false, path);
    }
    assert.equal(
      path.startsWith(`${["color", "palette"].join(".")}.`),
      false,
      path,
    );
    assert.equal(path.startsWith("glass."), false, path);
    assert.equal(path.startsWith("surface.1"), false, path);
    assert.equal(path.startsWith("surface.2"), false, path);
    assert.equal(path.startsWith("color.category.orange"), false, path);
    assert.equal(path.startsWith("color.category.blue"), false, path);
  }

  for (const requiredPath of [
    "color.surface.canvas",
    "color.surface.card",
    "color.surface.raised",
    "color.surface.glass",
    "color.surface.glassHover",
    "color.surface.mediaCanvas",
    "color.action.primary.bg",
    "color.action.destructive.bg",
    "color.status.info.fg",
    "color.status.error.fg",
    "color.focus.ring",
    "color.focus.ringOffset",
    "color.learning.lookup.bg",
    "color.learning.dictionaryMatch.bg",
    "color.learning.mastered.bg",
    "color.learning.reviewDue.bg",
    "color.learning.reviewOverdue.bg",
    "color.learning.transcriptCurrent.bg",
    "color.learning.audioActiveLine.bg",
    "color.learning.grammar.past",
    "color.data.series.1",
    "color.data.series.8",
    "color.data.studyTime.youtube",
    "color.data.heatmap.5",
    "color.category.reading.bg",
    "color.category.voice.bg",
  ]) {
    assert.equal(paths.has(requiredPath), true, requiredPath);
  }
});

test("semantic motion tokens generate numeric React Native values", async () => {
  const model = await loadTokenModel();
  const generatedFiles = buildGeneratedFiles(model);

  assert.equal(
    model.byName.get("motion.duration.standard")?.value,
    "{duration.medium}",
  );
  assert.equal(
    model.byName.get("motion.duration.splash")?.value,
    "{duration.slow}",
  );
  assert.equal(
    model.byName.get("motion.distance.entrance")?.value,
    "{spacing.3}",
  );
  assert.equal(
    model.byName.get("motion.stagger.section")?.value,
    "{duration.fast}",
  );

  const rnIndex = generatedFiles.get("rn/index.js");
  assert.match(rnIndex, /motionTokens/);
  assert.match(rnIndex, /standard: 220/);
  assert.match(rnIndex, /splash: 300/);
  assert.match(rnIndex, /entrance: 12/);
  assert.match(rnIndex, /section: 40/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /motionTokens/);
});

test("study-time colors keep eight activity series visually distinct", async () => {
  const model = await loadTokenModel();
  const generatedFiles = buildGeneratedFiles(model);
  const expectedStudyTimeColors = [
    ["reading", "{color.hue.yellow.500}", "#eab308", "studyTimeReading"],
    ["sentence", "{color.hue.okabeIto.green}", "#009e73", "studyTimeSentence"],
    ["visual", "{color.hue.okabeIto.vermillion}", "#d55e00", "studyTimeVisual"],
    ["youtube", "{color.hue.red.500}", "#ef4444", "studyTimeYoutube"],
    ["voice", "{color.hue.okabeIto.purple}", "#cc79a7", "studyTimeVoice"],
    ["review", "{color.neutral.700}", "#4b5563", "studyTimeReview"],
    ["podcast", "{color.hue.okabeIto.skyBlue}", "#56b4e9", "studyTimePodcast"],
    [
      "podcastIntensive",
      "{color.hue.okabeIto.blue}",
      "#0072b2",
      "studyTimePodcastIntensive",
    ],
  ];

  for (const [series, alias, hex, rnName] of expectedStudyTimeColors) {
    assert.equal(
      model.byName.get(`color.data.studyTime.${series}`)?.value,
      alias,
    );
    assert.match(
      generatedFiles.get("css/variables.css"),
      new RegExp(`--color-data-studyTime-${series}: ${hex};`),
    );
    assert.match(
      generatedFiles.get("rn/index.js"),
      new RegExp(`${rnName}: "${hex}"`),
    );
  }

  assert.equal(
    new Set(expectedStudyTimeColors.map(([, , hex]) => hex)).size,
    8,
  );
  assert.ok(rgbDistance("#eab308", "#d55e00") >= 80);
  const visualYoutubeDistance = rgbDistance("#d55e00", "#ef4444");
  assert.ok(visualYoutubeDistance >= 60 && visualYoutubeDistance <= 100);
  for (const [series, , hex] of expectedStudyTimeColors) {
    if (series !== "review") {
      assert.ok(rgbDistance("#4b5563", hex) >= 80, series);
    }
  }
  assert.ok(contrastRatio("#4b5563", "#ffffff") >= 4.5);
  assert.ok(contrastRatio("#0072b2", "#ffffff") >= 4.5);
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
  const mediaOverlayShadowToken = model.tokens.find(
    (token) => token.path.join(".") === "shadow.mediaOverlay",
  );
  assert.deepEqual(mediaOverlayShadowToken?.resolvedValue, {
    color: "#000000",
    x: "0px",
    y: "12px",
    blur: "24px",
    spread: "0px",
    opacity: 0.24,
    elevation: 3,
  });
  const requiredSurfacePaths = [
    "engineering.rn.surfaceStyles.appRoot.background",
    "engineering.rn.surfaceStyles.page.background",
    "engineering.rn.surfaceStyles.pageBackground.background",
    "engineering.rn.surfaceStyles.card.background",
    "engineering.rn.surfaceStyles.card.border",
    "engineering.rn.surfaceStyles.input.background",
    "engineering.rn.surfaceStyles.headerBorder.borderBottom",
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
    /buildComponentStyleObject\(\s*model,\s*"engineering\.rn\.surfaceStyles",\s*themeId,?\s*\)/,
  );
  assert.ok(
    model.tokens.some(
      (token) =>
        token.path.join(".") ===
        "engineering.nativeWindFallbacks.primarySoft.backgroundColor",
    ),
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /:root, \[data-theme="light"\]/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /--color-surface-canvas: #ffffff;/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /\[data-theme="dark"\] \{[\s\S]*--color-surface-canvas: #0a0a0a;/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /\[data-theme="dark"\] \{[\s\S]*color-scheme: dark;/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /--color-surface-mediaCanvas: #050505;/,
  );
  assert.match(
    generatedFiles.get("css/variables.css"),
    /--color-neutral-50: #f9fafb;/,
  );
  assert.doesNotMatch(generatedFiles.get("css/variables.css"), /--glass-/);
  assert.doesNotMatch(
    generatedFiles.get("css/variables.css"),
    /--surface-[12]/,
  );
  assert.doesNotMatch(
    generatedFiles.get("docs/tokens.table.json"),
    /color\.palette\.slate/,
  );
  assert.doesNotMatch(
    generatedFiles.get("docs/tokens.table.json"),
    /color\.palette\./,
  );
  assert.match(
    generatedFiles.get("css/variables.rgb.css"),
    /--color-surface-canvas-rgb: 255 255 255;/,
  );
  assert.match(
    generatedFiles.get("tailwind/preset.cjs"),
    /rgb\(var\(--color-surface-canvas-rgb\) \/ <alpha-value>\)/,
  );
  assert.match(
    generatedFiles.get("tailwind/preset.cjs"),
    /rgb\(var\(--color-surface-mediaCanvas-rgb\) \/ <alpha-value>\)/,
  );
  assert.match(
    generatedFiles.get("tailwind/preset.cjs"),
    /rgb\(var\(--color-focus-ring-rgb\) \/ <alpha-value>\)/,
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
  assert.match(generatedFiles.get("rn/index.js"), /colorTokensByTheme/);
  assert.match(
    generatedFiles.get("rn/index.js"),
    /dark:\s*\{[\s\S]*canvas: "#111827"/,
  );
  assert.match(generatedFiles.get("rn/index.d.ts"), /blackRgb/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /whiteRgb/);
  assert.match(generatedFiles.get("rn/index.js"), /wordHighlightBg/);
  assert.match(generatedFiles.get("rn/index.js"), /infoContainer/);
  assert.match(generatedFiles.get("rn/index.js"), /surface/);
  assert.match(generatedFiles.get("rn/index.js"), /mediaCanvas: "#050505"/);
  assert.match(
    generatedFiles.get("rn/shadows.js"),
    /mediaOverlay:\s*\{\s*shadowColor: "#000000",\s*shadowOpacity: 0\.24,\s*shadowRadius: 24,\s*shadowOffset:\s*\{\s*width: 0,\s*height: 12\s*\},\s*elevation: 3\s*\}/,
  );
  assert.match(generatedFiles.get("rn/index.js"), /action/);
  assert.match(generatedFiles.get("rn/index.js"), /status/);
  assert.match(generatedFiles.get("rn/index.js"), /learning/);
  assert.match(generatedFiles.get("rn/index.js"), /overlay/);
  assert.match(generatedFiles.get("rn/index.js"), /strong/);
  assert.doesNotMatch(
    generatedFiles.get("rn/index.js"),
    /overlay:\s*{[^}]*black/,
  );
  assert.match(generatedFiles.get("rn/index.js"), /focus/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /readonly focus/);
  assert.match(generatedFiles.get("rn/index.js"), /brand/);
  assert.match(generatedFiles.get("rn/index.js"), /hue/);
  assert.match(generatedFiles.get("rn/index.js"), /alpha/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /readonly brand/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /readonly hue/);
  assert.match(generatedFiles.get("rn/index.d.ts"), /readonly alpha/);
  assert.doesNotMatch(generatedFiles.get("rn/index.d.ts"), /readonly bg/);
  assert.doesNotMatch(generatedFiles.get("rn/index.d.ts"), /readonly accent/);
  assert.doesNotMatch(generatedFiles.get("rn/index.d.ts"), /readonly semantic/);
  assert.doesNotMatch(generatedFiles.get("rn/index.d.ts"), /readonly study/);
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
    generatedFiles.get("nativewind/fallbacks.js"),
    /nativeWindFallbackObjectsByTheme/,
  );
  assert.match(
    generatedFiles.get("nativewind/theme-vars.js"),
    /"--color-surface-canvas": "#111827"/,
  );
  assert.match(
    generatedFiles.get("nativewind/fallbacks.d.ts"),
    /NativeWindFallbackStyle/,
  );
  assert.match(
    generatedFiles.get("nativewind/fallbacks.d.ts"),
    /defaultThemeId/,
  );
  assert.doesNotMatch(
    generatedFiles.get("nativewind/fallbacks.d.ts"),
    /themeVariablesByTheme/,
  );
  assert.match(
    generatedFiles.get("nativewind/index.d.ts"),
    /themeVariablesByTheme/,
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
    "resolvedValues",
    "webValue",
    "rnValue",
    "webValuesByTheme",
    "rnValuesByTheme",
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
  assert.ok(manifest.editableRoots.includes("engineering"));
  assert.equal(
    docsRows
      .find((row) => row.path === "component.card.glass.bg")
      ?.generatedOutputs.includes("nativewind"),
    false,
  );
  assert.equal(
    docsRows
      .find(
        (row) =>
          row.path ===
          "engineering.nativeWindFallbacks.primarySoft.backgroundColor",
      )
      ?.generatedOutputs.includes("nativewind"),
    true,
  );
  assert.equal(
    docsRows.find(
      (row) =>
        row.path ===
        "engineering.nativeWindFallbacks.primarySoft.backgroundColor",
    )?.layer,
    "engineering",
  );
  for (const field of [
    "generatedAt",
    "tokenCount",
    "sources",
    "outputs",
    "legacyExcluded",
    "editableRoots",
    "defaultThemeId",
    "themes",
  ]) {
    assert.ok(Object.hasOwn(manifest, field), field);
  }
  assert.doesNotMatch(
    generatedFiles.get("docs/tokens.table.json"),
    /cyber-noir/,
  );
});

test("generated declarations derive theme IDs from the registry model", async () => {
  const model = await loadTokenModel();
  const extendedThemeId = "dim";
  const extendedModel = {
    ...model,
    themeIds: [...model.themeIds, extendedThemeId],
    themes: [...model.themes, { id: extendedThemeId, colorScheme: "dark" }],
    tokens: model.tokens.map((tokenEntry) => ({
      ...tokenEntry,
      resolvedValues: {
        ...tokenEntry.resolvedValues,
        [extendedThemeId]: tokenEntry.resolvedValues.dark,
      },
      rgbTriplets: {
        ...tokenEntry.rgbTriplets,
        [extendedThemeId]: tokenEntry.rgbTriplets.dark,
      },
    })),
  };
  const generatedFiles = buildGeneratedFiles(extendedModel);

  assert.match(
    generatedFiles.get("rn/index.d.ts"),
    /readonly \["light", "dark", "dim"\]/,
  );
  for (const output of [
    "rn/shadows.d.ts",
    "rn/status.d.ts",
    "rn/surfaces.d.ts",
    "nativewind/index.d.ts",
    "nativewind/theme-vars.d.ts",
  ]) {
    assert.match(
      generatedFiles.get(output),
      /"light" \| "dark" \| "dim"/,
      output,
    );
  }
});

function token($value, $type = "color", themes = undefined) {
  const result = { $value, $type };
  if (themes) {
    result.$extensions = { "com.lumoralingo": { themes } };
  }
  return result;
}

function contrastRatio(foreground, background) {
  const fg = relativeLuminance(hexToRgb(foreground));
  const bg = relativeLuminance(hexToRgb(background));
  const lighter = Math.max(fg, bg);
  const darker = Math.min(fg, bg);
  return (lighter + 0.05) / (darker + 0.05);
}

function rgbDistance(first, second) {
  const firstRgb = hexToRgb(first);
  const secondRgb = hexToRgb(second);
  return Math.sqrt(
    firstRgb.reduce((sum, channel, index) => {
      const difference = channel - secondRgb[index];
      return sum + difference ** 2;
    }, 0),
  );
}

function relativeLuminance([r, g, b]) {
  return [r, g, b]
    .map((channel) => {
      const value = channel / 255;
      return value <= 0.03928
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    })
    .reduce(
      (sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index],
      0,
    );
}

function hexToRgb(hex) {
  const normalized = hex.replace("#", "");
  return [0, 2, 4].map((offset) =>
    Number.parseInt(normalized.slice(offset, offset + 2), 16),
  );
}

async function createFixtureTokenRoot(options = {}) {
  const root = await mkdtemp(join(tmpdir(), "lumoralingo-ui-tokens-"));
  const componentCardValue =
    options.componentCardValue ?? "{color.surface.card}";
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
      surface: {
        canvas: token(
          "{color.core.white}",
          "color",
          options.semanticCanvasThemes,
        ),
        card: token("{color.core.white}", "color", options.semanticCardThemes),
      },
      text: {
        primary: token(
          "{color.core.black}",
          "color",
          options.semanticTextThemes,
        ),
      },
      action: {
        primary: {
          bg: token("{color.core.black}", "color"),
        },
      },
      status: {
        success: {
          bg: token(semanticSuccessValue, "color"),
        },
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
