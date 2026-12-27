import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  buildGeneratedFiles,
  loadTokenModel,
  validateTokenRoot,
} from "../token-utils.mjs";

// Independent sRGB expectations for the shared Neutral palette.
const neutral = {
  "color.surface.canvas": ["#ffffff", "#0C0C0F"],
  "color.surface.desktopCanvas": ["#ffffff", "#0C0C0F"],
  "color.surface.card": ["#ffffff", "#171717"],
  "color.surface.raised": ["#ffffff", "#171717"],
  "color.surface.subtle": ["#f5f5f5", "#262626"],
  "color.text.primary": ["#0C0C0F", "#fafafa"],
  "color.text.secondary": ["#737373", "#a1a1a1"],
  "color.action.primary.bg": ["#171717", "#e5e5e5"],
  "color.action.primary.fg": ["#fafafa", "#171717"],
  "color.action.secondary.bg": ["#f5f5f5", "#262626"],
  "color.action.secondary.fg": ["#171717", "#fafafa"],
  "color.border.default": ["#e5e5e5", "rgba(255, 255, 255, 0.1)"],
  "color.border.input": ["#e5e5e5", "rgba(255, 255, 255, 0.15)"],
  "color.focus.ring": ["#a1a1a1", "#737373"],
  "component.card.default.bg": ["#ffffff", "#171717"],
  "component.button.primary.bg": ["#171717", "#e5e5e5"],
  "component.button.secondary.fg": ["#171717", "#fafafa"],
  "component.input.default.bg": ["#f5f5f5", "#262626"],
  "component.input.default.border": ["#e5e5e5", "rgba(255, 255, 255, 0.15)"],
};

const importGenerated = (source) =>
  import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
  );

test("Web CSS, JS and Storybook documentation resolve the same Neutral palette", async () => {
  const model = await loadTokenModel();
  const files = buildGeneratedFiles(model);
  const { tokens } = await importGenerated(files.get("js/index.js"));
  const docs = JSON.parse(files.get("docs/tokens.table.json"));
  const css = files.get("css/variables.css");
  const [lightCss, darkCss] = css.split('[data-theme="dark"]');
  for (const [path, [light, dark]] of Object.entries(neutral)) {
    const expected = { light, dark };
    assert.deepEqual(
      tokens.find((token) => token.path.join(".") === path)
        .resolvedValuesByTarget.web,
      expected,
      path,
    );
    assert.deepEqual(
      tokens.find((token) => token.path.join(".") === path)
        .resolvedValuesByTarget.rn,
      expected,
      `Mobile ${path}`,
    );
    assert.deepEqual(
      docs.find((row) => row.path === path).webValuesByTheme,
      expected,
      path,
    );
    const name = path.replaceAll(".", "-");
    assert.ok(lightCss.includes(`--${name}: ${light.toLowerCase()};`), path);
    assert.ok(darkCss.includes(`--${name}: ${dark.toLowerCase()};`), path);
  }
  assert.match(
    files.get("css/variables.rgb.css"),
    /\[data-theme="dark"\][\s\S]*--color-border-default-rgb: 255 255 255;/,
  );
  await validateTokenRoot();
});

test("Web alpha colors preserve their intrinsic alpha with Tailwind opacity modifiers", async () => {
  const files = buildGeneratedFiles(await loadTokenModel());
  const { default: preset } = await importGenerated(
    files.get("tailwind/preset.mjs"),
  );
  const colors = preset.theme.extend.colors;
  assert.equal(
    colors.border.DEFAULT,
    "color-mix(in srgb, var(--color-border-default) calc(<alpha-value> * 100%), transparent)",
  );
  assert.equal(
    colors.border.input,
    "color-mix(in srgb, var(--color-border-input) calc(<alpha-value> * 100%), transparent)",
  );
  assert.equal(
    colors.action.ghost.bg,
    "color-mix(in srgb, var(--color-action-ghost-bg) calc(<alpha-value> * 100%), transparent)",
  );
  assert.equal(
    colors.surface.canvas,
    "rgb(var(--color-surface-canvas-rgb) / <alpha-value>)",
  );
});

test("neutral interaction roles remain visibly distinct from resting surfaces", async () => {
  const model = await loadTokenModel();
  const value = (path, theme) =>
    model.tokens.find((entry) => entry.path.join(".") === path)
      .resolvedValuesByTarget.web[theme];
  for (const theme of ["light", "dark"]) {
    for (const role of ["card", "raised", "glass"]) {
      assert.notEqual(
        value(`color.surface.${role}`, theme),
        value(`color.surface.${role}Hover`, theme),
        `${theme} ${role}`,
      );
    }
    for (const action of ["primary", "secondary"]) {
      const normal = value(`color.action.${action}.bg`, theme);
      const hover = value(`color.action.${action}.bgHover`, theme);
      const pressed = value(`color.action.${action}.bgPressed`, theme);
      assert.equal(
        new Set([normal, hover, pressed]).size,
        3,
        `${theme} ${action}`,
      );
    }
  }
});

test("Mobile shares Neutral chrome while domain colors stay platform-independent", async () => {
  const model = await loadTokenModel();
  for (const token of model.tokens.filter((entry) => entry.type === "color")) {
    assert.deepEqual(
      token.resolvedValuesByTarget.rn,
      token.resolvedValues,
      token.path.join("."),
    );
    if (
      /^color\.(status|learning|data|category)\./.test(token.path.join("."))
    ) {
      assert.deepEqual(
        token.resolvedValuesByTarget.web,
        token.resolvedValues,
        token.path.join("."),
      );
    }
  }
  const files = buildGeneratedFiles(model);
  const rn = await importGenerated(files.get("rn/index.js"));
  const nw = await importGenerated(files.get("nativewind/theme-vars.js"));
  const surfaces = await importGenerated(files.get("rn/surfaces.js"));
  for (const [theme, canvas, card, text] of [
    ["light", "#ffffff", "#ffffff", "#0C0C0F"],
    ["dark", "#0C0C0F", "#171717", "#fafafa"],
  ]) {
    assert.equal(rn.colorTokensByTheme[theme].surface.canvas, canvas);
    assert.equal(rn.colorTokensByTheme[theme].surface.card, card);
    assert.equal(rn.colorTokensByTheme[theme].text.primary, text);
    assert.equal(
      nw.themeVariablesByTheme[theme]["--color-surface-canvas"],
      canvas.toLowerCase(),
    );
    assert.equal(
      surfaces.surfaceStylesByTheme[theme].appRoot.backgroundColor,
      canvas,
    );
  }
});

test("RN control roles and NativeWind preserve translucent border and ghost alpha", async () => {
  const files = buildGeneratedFiles(await loadTokenModel());
  const { colorTokensByTheme: rn } = await importGenerated(
    files.get("rn/index.js"),
  );
  const { themeVariablesByTheme: vars } = await importGenerated(
    files.get("nativewind/theme-vars.js"),
  );
  const { default: preset } = await importGenerated(
    files.get("nativewind/preset.mjs"),
  );
  const { surfaceStylesByTheme: surfaces } = await importGenerated(
    files.get("rn/surfaces.js"),
  );
  for (const theme of ["light", "dark"]) {
    assert.notEqual(rn[theme].surface.card, rn[theme].surface.cardHover);
    assert.notEqual(
      rn[theme].action.primaryBg,
      rn[theme].action.primaryBgPressed,
    );
    assert.notEqual(
      rn[theme].action.secondaryBg,
      rn[theme].action.secondaryBgPressed,
    );
    assert.equal(rn[theme].action.ghostBg, "transparent");
    assert.equal(surfaces[theme].input.borderColor, rn[theme].border.input);
    assert.equal(
      surfaces[theme].input.backgroundColor,
      rn[theme].surface.subtle,
    );
  }
  assert.equal(rn.dark.border.default, "rgba(255, 255, 255, 0.1)");
  assert.equal(vars.dark["--color-border-default-rgb"], "255 255 255");
  assert.equal(vars.dark["--color-border-default-alpha"], 0.1);
  assert.equal(vars.dark["--color-border-input-alpha"], 0.15);
  assert.equal(vars.light["--color-border-default-alpha"], 1);
  assert.equal(vars.dark["--color-action-ghost-bg-alpha"], 0);
  assert.equal(
    preset.theme.extend.colors.border.DEFAULT,
    "rgb(var(--color-border-default-rgb) / calc(var(--color-border-default-alpha) * <alpha-value>))",
  );
});

async function withTargetFixture(run) {
  const root = await mkdtemp(join(tmpdir(), "noquitlingo-target-tokens-"));
  const write = async (layer, object) => {
    await mkdir(join(root, "tokens", layer), { recursive: true });
    await writeFile(
      join(root, "tokens", layer, "color.json"),
      JSON.stringify(object),
    );
  };
  try {
    await write("primitive", {
      color: {
        core: {
          black: { $value: "#000000", $type: "color" },
          white: { $value: "#ffffff", $type: "color" },
        },
      },
    });
    await run(root, write);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const targetToken = (web) => ({
  $type: "color",
  $value: "{color.core.white}",
  $extensions: { "com.noquitlingo": { targets: { web } } },
});

test("target validation rejects raw semantic values, invalid theme IDs and wrong alias layers", async () => {
  for (const [override, error] of [
    ["#123456", /semantic target overrides must alias primitive/],
    [
      { value: "{color.core.white}", themes: { night: "{color.core.black}" } },
      /unknown theme ID/,
    ],
    [
      { value: "{color.core.white}", themes: { dark: "#123456" } },
      /semantic theme overrides must alias primitive/,
    ],
    ["{color.surface.other}", /semantic target overrides must alias primitive/],
  ]) {
    await withTargetFixture(async (root, write) => {
      await write("semantic", {
        color: {
          surface: {
            canvas: targetToken(override),
            other: { $value: "{color.core.white}", $type: "color" },
          },
        },
      });
      await assert.rejects(() => validateTokenRoot(root), error);
    });
  }
});

test("target-only low contrast and alias cycles fail validation", async () => {
  await withTargetFixture(async (root, write) => {
    await write("semantic", {
      color: {
        surface: { canvas: targetToken("{color.core.white}") },
        text: {
          primary: {
            ...targetToken("{color.core.white}"),
            $value: "{color.core.black}",
          },
        },
      },
    });
    await assert.rejects(() => validateTokenRoot(root), /theme contrast/);
    await write("semantic", {
      color: { surface: { canvas: targetToken("{color.surface.canvas}") } },
    });
    await assert.rejects(() => loadTokenModel(root), /Circular token alias/);
  });
});
