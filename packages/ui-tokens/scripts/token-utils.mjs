import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { hexToRgbTriplet as transformHexToRgbTriplet } from "../config/transforms/rgb-triplet.mjs";
import { toRnShadow as transformToRnShadow } from "../config/transforms/rn-shadow.mjs";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = dirname(SCRIPT_DIR);
const EDITABLE_TOKEN_ROOTS = ["primitive", "semantic", "component"];
const ALIAS_RE = /^\{([^}]+)\}$/;

export const hexToRgbTriplet = transformHexToRgbTriplet;

export async function validateTokenRoot(root = PACKAGE_ROOT) {
  const tokensRoot = join(root, "tokens");
  if (existsSync(join(tokensRoot, "platform"))) {
    throw new Error(
      "tokens/platform is not allowed; use transforms/formats or token metadata for platform differences",
    );
  }

  await validateTokenDirectories(tokensRoot);

  const directTokenFiles = (
    await safeReaddir(tokensRoot, { withFileTypes: true })
  )
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name);
  if (directTokenFiles.length > 0) {
    throw new Error(
      `tokens root JSON files are not allowed: ${directTokenFiles.join(", ")}. Use tokens/{primitive,semantic,component}`,
    );
  }

  const model = await loadTokenModel(root);
  await validateMigrationAllowlist(root);
  for (const token of model.tokens) {
    const aliasPath = getAliasPath(token.value);
    if (isSemanticToken(token) && !isPrimitiveAlias(aliasPath, model.byName)) {
      throw new Error(
        `semantic tokens must alias primitive tokens: ${token.path.join(".")}`,
      );
    }
    if (!isComponentColorToken(token)) continue;
    if (!aliasPath || !isSemanticAlias(aliasPath)) {
      throw new Error(
        `component color tokens must alias semantic tokens: ${token.path.join(".")}`,
      );
    }
  }

  for (const token of model.tokens) {
    if (
      token.type === "dimension" &&
      typeof token.resolvedValue === "string" &&
      token.resolvedValue.endsWith("rem")
    ) {
      throw new Error(
        `RN numeric tokens do not support rem values: ${token.path.join(".")}`,
      );
    }
    if (token.type === "shadow" && !isShadowObject(token.resolvedValue)) {
      throw new Error(
        `shadow tokens must use structured object values: ${token.path.join(".")}`,
      );
    }
  }

  return true;
}

export async function loadTokenModel(root = PACKAGE_ROOT) {
  const tokenFiles = await collectDefaultTokenFiles(root);
  const rawTokens = [];

  for (const filePath of tokenFiles) {
    const json = JSON.parse(await readFile(filePath, "utf8"));
    const source = normalizePath(relative(root, filePath));
    collectTokenLeaves(json, [], source, rawTokens);
  }

  assertNoDuplicateTokenPaths(rawTokens);
  const byName = new Map(
    rawTokens.map((token) => [token.path.join("."), token]),
  );
  const tokens = rawTokens.map((token) => {
    const resolvedValue = resolveTokenValue(token, byName);
    return {
      ...token,
      name: token.path.join("-"),
      resolvedValue,
      rgbTriplet:
        token.type === "color" ? hexToRgbTriplet(resolvedValue) : null,
    };
  });

  return { root, tokens, byName };
}

export function buildGeneratedFiles(model) {
  const files = new Map();
  files.set("css/variables.css", buildCssVariables(model));
  files.set("css/variables.rgb.css", buildCssRgbVariables(model));
  files.set("tailwind/preset.cjs", buildTailwindPreset(model));
  files.set("tailwind/preset.mjs", buildTailwindPresetMjs(model));
  files.set("tailwind/preset.d.ts", buildTailwindTypes());
  files.set("ts/tokens.js", buildTsTokens(model));
  files.set("ts/tokens.d.ts", buildTsTypes());
  files.set("ts/token-paths.js", buildTokenPaths(model));
  files.set("ts/token-paths.d.ts", buildTokenPathTypes());
  files.set("js/index.js", buildJsIndex(model));
  files.set("js/index.d.ts", buildJsTypes());
  files.set("rn/index.js", buildRnIndex(model));
  files.set("rn/index.d.ts", buildRnTypes());
  files.set("rn/shadows.js", buildRnShadows(model));
  files.set("rn/shadows.d.ts", buildRnShadowTypes());
  files.set("rn/status.js", buildRnStatus(model));
  files.set("rn/status.d.ts", buildRnStatusTypes());
  files.set("rn/surfaces.js", buildRnSurfaces(model));
  files.set("rn/surfaces.d.ts", buildRnSurfacesTypes());
  files.set("nativewind/index.js", buildNativeWindIndex(model));
  files.set("nativewind/index.d.ts", buildNativeWindTypes());
  files.set("nativewind/preset.cjs", buildNativeWindPreset(model));
  files.set("nativewind/preset.mjs", buildNativeWindPresetMjs(model));
  files.set("nativewind/preset.d.ts", buildTailwindTypes());
  files.set("nativewind/fallbacks.js", buildNativeWindFallbacks(model));
  files.set("nativewind/fallbacks.d.ts", buildNativeWindFallbackTypes());
  files.set("docs/tokens.table.json", buildDocsTable(model));
  files.set("docs/tokens.manifest.json", buildDocsManifest(model, files));
  return files;
}

export async function writeGeneratedFiles(
  model,
  outputRoot = join(model.root, "generated"),
) {
  const files = buildGeneratedFiles(model);
  await rm(outputRoot, { recursive: true, force: true });
  for (const [relativePath, content] of files) {
    const filePath = join(outputRoot, relativePath);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }
}

export async function collectDefaultTokenFiles(root = PACKAGE_ROOT) {
  const files = [];
  const tokensRoot = join(root, "tokens");
  for (const tokenRoot of EDITABLE_TOKEN_ROOTS) {
    await collectJsonFiles(join(tokensRoot, tokenRoot), files);
  }
  return files.sort((a, b) => normalizePath(a).localeCompare(normalizePath(b)));
}

function buildCssVariables(model) {
  const lines = [
    "/* Generated by @lumoralingo/ui-tokens. Do not edit directly. */",
    '@import "./variables.rgb.css";',
    ':root, [data-theme="light"] {',
  ];

  for (const token of model.tokens) {
    const value = formatCssValue(token.resolvedValue);
    lines.push(`  --${token.name}: ${value};`);
  }

  lines.push("}", "");
  return lines.join("\n");
}

function buildCssRgbVariables(model) {
  const lines = [
    "/* Generated by @lumoralingo/ui-tokens. Do not edit directly. */",
    ':root, [data-theme="light"] {',
  ];

  for (const token of model.tokens) {
    if (token.rgbTriplet) {
      lines.push(`  --${token.name}-rgb: ${token.rgbTriplet};`);
    }
  }

  lines.push("}", "");
  return lines.join("\n");
}

function buildTailwindPreset(model) {
  const preset = buildTailwindPresetObject(model, "web");
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nmodule.exports = ${stringifyForJs(preset)};\n`;
}

function buildTailwindPresetMjs(model) {
  const preset = buildTailwindPresetObject(model, "web");
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nconst preset = ${stringifyForJs(preset)};\nexport default preset;\n`;
}

function buildTailwindPresetObject(model, target) {
  const get = createTokenGetter(model, target);
  const rgb = (path) => toTailwindColorVar(model, path);
  const raw = (path) => toTailwindVar(model, path);

  return {
    theme: {
      extend: {
        colors: {
          bg: {
            base: rgb("color.bg.base"),
            subtle: rgb("color.bg.subtle"),
            surface: rgb("color.bg.surface"),
            elevated: rgb("color.bg.elevated"),
            overlay: rgb("color.bg.overlay"),
            gradient: {
              start: raw("color.bg.gradient.start"),
              end: raw("color.bg.gradient.end"),
            },
          },
          text: {
            primary: rgb("color.text.primary"),
            secondary: rgb("color.text.secondary"),
            muted: rgb("color.text.muted"),
            inverse: rgb("color.text.inverse"),
          },
          border: {
            DEFAULT: rgb("color.border.default"),
            default: rgb("color.border.default"),
            subtle: rgb("color.border.subtle"),
            hover: rgb("color.border.hover"),
          },
          accent: mapColorGroup(get, "color.accent", [
            "primary",
            "secondary",
            "danger",
            "info",
            "warning",
            "success",
          ]),
          semantic: {
            info: {
              DEFAULT: rgb("color.semantic.info"),
              container: raw("color.semantic.info.container"),
            },
            success: {
              DEFAULT: rgb("color.semantic.success"),
              container: raw("color.semantic.success.container"),
            },
            warning: {
              DEFAULT: rgb("color.semantic.warning"),
              container: raw("color.semantic.warning.container"),
            },
            danger: {
              DEFAULT: rgb("color.semantic.danger"),
              container: raw("color.semantic.danger.container"),
            },
          },
          chart: mapColorGroup(get, "color.chart", [
            "1",
            "2",
            "3",
            "4",
            "5",
            "6",
          ]),
          neon: mapColorGroup(get, "color.neon", [
            "green",
            "cyan",
            "purple",
            "pink",
            "lime",
            "magenta",
            "yellow",
            "gold",
          ]),
          category: mapColorGroup(get, "color.category", [
            "orange",
            "blue",
            "amber",
            "red",
            "gray",
            "indigo",
            "yellow",
          ]),
          light: {
            surface: rgb("color.light.surface"),
            border: rgb("color.light.border"),
            text: rgb("color.light.text"),
            muted: rgb("color.light.text.muted"),
          },
          glass: {
            bg: raw("glass.bg"),
            border: raw("glass.border"),
            hover: raw("glass.hover"),
          },
          surface: {
            1: raw("surface.1"),
            2: raw("surface.2"),
          },
        },
        fontFamily: {
          sans: get("font.family.sans"),
          serif: get("font.family.serif"),
          mono: get("font.family.mono"),
        },
        boxShadow: {
          soft: raw("shadow.soft"),
          accent: raw("shadow.accent"),
          glow: raw("shadow.glow"),
          card: raw("shadow.card"),
          float: raw("shadow.float"),
        },
        backgroundImage: {
          grid: raw("background.image.grid"),
        },
        backgroundSize: {
          grid: raw("background.size.grid"),
        },
        borderRadius: {
          "2xl": raw("radius.2xl"),
          "3xl": raw("radius.3xl"),
          "4xl": raw("radius.4xl"),
        },
      },
    },
  };
}

function buildTailwindTypes() {
  return `import type { Config } from "tailwindcss";\ndeclare const preset: Partial<Config>;\nexport default preset;\n`;
}

function buildJsIndex(model) {
  const tokens = model.tokens.map((token) => ({
    name: token.name,
    path: token.path,
    type: token.type,
    value: token.value,
    resolvedValue: token.resolvedValue,
    description: token.description ?? "",
    extensions: token.extensions ?? {},
  }));
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const tokens = ${stringifyForJs(tokens)};\nexport default tokens;\n`;
}

function buildJsTypes() {
  return `export interface GeneratedToken {\n  name: string;\n  path: string[];\n  type: string;\n  value: unknown;\n  resolvedValue: unknown;\n  description: string;\n  extensions: Record<string, unknown>;\n}\nexport declare const tokens: GeneratedToken[];\nexport default tokens;\n`;
}

function buildTsTokens(model) {
  return buildJsIndex(model);
}

function buildTsTypes() {
  return buildJsTypes();
}

function buildTokenPaths(model) {
  const tokenPaths = model.tokens.map((token) => token.path.join("."));
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const tokenPaths = ${stringifyForJs(tokenPaths)};\nexport default tokenPaths;\n`;
}

function buildTokenPathTypes() {
  return `export declare const tokenPaths: readonly string[];\nexport default tokenPaths;\n`;
}

function buildRnIndex(model) {
  const rn = buildRnTokenObject(model);
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const colorTokens = ${stringifyForJs(rn.colorTokens)};\nexport const spacingTokens = ${stringifyForJs(rn.spacingTokens)};\nexport const radiusTokens = ${stringifyForJs(rn.radiusTokens)};\nexport const rgbaToken = (rgb, opacity) => \`rgba(${"${rgb}"}, ${"${opacity}"})\`;\nexport default { colorTokens, spacingTokens, radiusTokens, rgbaToken };\n`;
}

function buildRnTypes() {
  return `export declare const colorTokens: {\n  readonly core: { readonly black: string; readonly blackRgb: string; readonly white: string; readonly whiteRgb: string };\n  readonly text: Record<string, string>;\n  readonly bg: Record<string, string>;\n  readonly border: Record<string, string>;\n  readonly accent: Record<string, string>;\n  readonly semantic: Record<string, string>;\n  readonly study: { readonly highlightBg: string; readonly highlightBgRgb: string; readonly highlightBorder: string };\n};\nexport declare const spacingTokens: Record<string, number>;\nexport declare const radiusTokens: Record<string, number>;\nexport declare const rgbaToken: (rgb: string, opacity: number) => string;\ndeclare const _default: { colorTokens: typeof colorTokens; spacingTokens: typeof spacingTokens; radiusTokens: typeof radiusTokens; rgbaToken: typeof rgbaToken };\nexport default _default;\n`;
}

function buildRnShadows(model) {
  const shadowTokens = Object.fromEntries(
    model.tokens
      .filter((token) => token.path[0] === "shadow")
      .map((token) => [token.path.slice(1).join("."), transformToRnShadow(token.resolvedValue)]),
  );
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const shadowTokens = ${stringifyForJs(shadowTokens)};\nexport default shadowTokens;\n`;
}

function buildRnShadowTypes() {
  return `export declare const shadowTokens: Record<string, unknown>;\nexport default shadowTokens;\n`;
}

function buildRnSurfaces(model) {
  const surfaceStyles = buildComponentStyleObject(model, "component.surfaceStyles");
  normalizeShadowOffsets(surfaceStyles);
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const surfaceStyles = ${stringifyForJs(surfaceStyles)};\nexport default surfaceStyles;\n`;
}

function buildRnSurfacesTypes() {
  return `export declare const surfaceStyles: Record<string, Record<string, unknown>>;\nexport default surfaceStyles;\n`;
}

function buildRnStatus(model) {
  const statusStyles = buildComponentStyleObject(model, "component.status");
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const statusStyles = ${stringifyForJs(statusStyles)};\nexport const statusToViewStyle = (key) => {\n  const style = statusStyles[key];\n  return { borderColor: style.borderColor, backgroundColor: style.backgroundColor };\n};\nexport const statusToTextStyle = (key) => ({ color: statusStyles[key].textColor });\nexport default { statusStyles, statusToViewStyle, statusToTextStyle };\n`;
}

function buildRnStatusTypes() {
  return `export declare const statusStyles: Record<string, { borderColor: string; backgroundColor: string; textColor: string }>;\nexport declare const statusToViewStyle: (key: keyof typeof statusStyles) => { borderColor: string; backgroundColor: string };\nexport declare const statusToTextStyle: (key: keyof typeof statusStyles) => { color: string };\ndeclare const _default: { statusStyles: typeof statusStyles; statusToViewStyle: typeof statusToViewStyle; statusToTextStyle: typeof statusToTextStyle };\nexport default _default;\n`;
}

function buildNativeWindIndex(model) {
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport { nativeWindFallbackObjects } from "./fallbacks.js";\nexport { default } from "./fallbacks.js";\n`;
}

function buildNativeWindTypes() {
  return `export type NativeWindFallbackStyle = {\n  readonly backgroundColor?: string;\n  readonly borderColor?: string;\n  readonly borderTopColor?: string;\n  readonly borderRightColor?: string;\n  readonly borderBottomColor?: string;\n  readonly borderLeftColor?: string;\n  readonly color?: string;\n};\nexport declare const nativeWindFallbackObjects: Record<string, NativeWindFallbackStyle>;\nexport default nativeWindFallbackObjects;\n`;
}

function buildNativeWindPreset(model) {
  const preset = buildTailwindPresetObject(model, "rn");
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nmodule.exports = ${stringifyForJs(preset)};\n`;
}

function buildNativeWindPresetMjs(model) {
  const preset = buildTailwindPresetObject(model, "rn");
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nconst preset = ${stringifyForJs(preset)};\nexport default preset;\n`;
}

function buildNativeWindFallbacks(model) {
  const fallbackObjects = buildNativeWindFallbackObject(model);
  return `// Generated by @lumoralingo/ui-tokens. Do not edit directly.\nexport const nativeWindFallbackObjects = ${stringifyForJs(fallbackObjects)};\nexport default nativeWindFallbackObjects;\n`;
}

function buildNativeWindFallbackTypes() {
  return buildNativeWindTypes();
}

function buildDocsTable(model) {
  const rows = model.tokens.map((token) => ({
    name: token.name,
    path: token.path.join("."),
    tokenPath: token.path.join("."),
    layer: getTokenLayer(token),
    type: token.type,
    canonicalValue: token.value,
    value: token.value,
    resolvedValue: token.resolvedValue,
    webValue: getResolvedValueForTarget(token, "web"),
    rnValue: getResolvedValueForTarget(token, "rn"),
    webCssVar: `--${token.name}`,
    webRgbVar: token.rgbTriplet ? `--${token.name}-rgb` : null,
    description: token.description ?? "",
    extensions: token.extensions ?? {},
    generatedOutputs: getGeneratedOutputsForToken(token),
    status: "active",
    source: token.source,
  }));
  return `${JSON.stringify(rows, null, 2)}\n`;
}

function getTokenLayer(token) {
  if (token.source.includes("/primitive/")) return "primitive";
  if (token.source.includes("/semantic/")) return "semantic";
  if (token.source.includes("/component/")) return "component";
  return token.path[0];
}

function getGeneratedOutputsForToken(token) {
  const outputs = ["css", "tailwind", "ts", "docs"];
  if (["color", "dimension", "number"].includes(token.type)) outputs.push("rn");
  if (token.type === "shadow") outputs.push("rn/shadows");
  if (token.path[0] === "component") outputs.push("nativewind");
  return outputs;
}

function buildDocsManifest(model, files) {
  const sourceSet = new Set(model.tokens.map((token) => token.source));
  const manifest = {
    generatedAt: "1970-01-01T00:00:00.000Z",
    tokenCount: model.tokens.length,
    sources: [...sourceSet].sort(),
    outputs: [...files.keys()].sort(),
    legacyExcluded: true,
    editableRoots: EDITABLE_TOKEN_ROOTS,
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function buildRnTokenObject(model) {
  const get = createTokenGetter(model);
  const rgbComma = (path) => hexToRgbTriplet(get(path))?.replaceAll(" ", ", ");
  const numberPx = (path) =>
    Number.parseFloat(String(get(path)).replace("px", ""));

  return {
    colorTokens: {
      core: {
        black: get("color.core.black"),
        blackRgb: rgbComma("color.core.black"),
        white: get("color.core.white"),
        whiteRgb: rgbComma("color.core.white"),
      },
      text: {
        primary: get("color.text.primary"),
        secondary: get("color.text.secondary"),
        muted: get("color.text.muted"),
        inverse: get("color.text.inverse"),
      },
      bg: {
        base: get("color.bg.base"),
        baseRgb: rgbComma("color.bg.base"),
        subtle: get("color.bg.subtle"),
        subtleRgb: rgbComma("color.bg.subtle"),
        surface: get("color.bg.surface"),
        surfaceRgb: rgbComma("color.bg.surface"),
        elevated: get("color.bg.elevated"),
        elevatedRgb: rgbComma("color.bg.elevated"),
      },
      border: {
        default: get("color.border.default"),
        subtle: get("color.border.subtle"),
      },
      accent: {
        primaryHex: get("color.accent.primary"),
        primaryRgb: rgbComma("color.accent.primary"),
        secondaryHex: get("color.accent.secondary"),
        secondaryRgb: rgbComma("color.accent.secondary"),
        infoHex: get("color.accent.info"),
        infoRgb: rgbComma("color.accent.info"),
      },
      semantic: {
        success: get("color.semantic.success"),
        danger: get("color.semantic.danger"),
        warning: get("color.semantic.warning"),
        info: get("color.semantic.info"),
        successContainer: get("color.semantic.success.container"),
        dangerContainer: get("color.semantic.danger.container"),
        warningContainer: get("color.semantic.warning.container"),
        infoContainer: get("color.semantic.info.container"),
        successRgb: rgbComma("color.semantic.success"),
        dangerRgb: rgbComma("color.semantic.danger"),
        warningRgb: rgbComma("color.semantic.warning"),
        infoRgb: rgbComma("color.semantic.info"),
      },
      study: {
        highlightBg: get("color.study.highlight.bg"),
        highlightBgRgb: rgbComma("color.study.highlight.bg"),
        highlightBorder: get("color.study.highlight.border"),
      },
    },
    spacingTokens: {
      xs: numberPx("spacing.1"),
      sm: numberPx("spacing.2"),
      md: numberPx("spacing.3"),
      lg: numberPx("spacing.4"),
      xl: numberPx("spacing.5"),
      xxl: numberPx("spacing.6"),
    },
    radiusTokens: {
      sm: numberPx("radius.sm"),
      md: numberPx("radius.md"),
      lg: numberPx("radius.lg"),
      xl: numberPx("radius.xl"),
      "2xl": numberPx("radius.2xl"),
      xxl: numberPx("radius.3xl"),
    },
  };
}

function buildNativeWindFallbackObject(model) {
  return buildComponentStyleObject(model, "component.nativeWindFallbacks");
}

function mapColorGroup(get, prefix, keys) {
  return Object.fromEntries(
    keys.map((key) => {
      const path = `${prefix}.${key}`;
      get(path);
      return [key, toTailwindColorVarFromPath(path)];
    }),
  );
}

function toTailwindColorVar(model, path) {
  const get = createTokenGetter(model);
  get(path);
  return toTailwindColorVarFromPath(path);
}

function toTailwindColorVarFromPath(path) {
  return `rgb(var(--${pathToCssVarName(path)}-rgb) / <alpha-value>)`;
}

function toTailwindVar(model, path) {
  const get = createTokenGetter(model);
  get(path);
  return `var(--${pathToCssVarName(path)})`;
}

function formatCssValue(value) {
  if (Array.isArray(value)) return value.join(", ");
  if (isShadowObject(value)) return formatShadowCssValue(value);
  if (typeof value === "string" && value.startsWith("#"))
    return value.toLowerCase();
  return String(value);
}

function formatShadowCssValue(value) {
  const color = formatShadowColor(value.color, value.opacity);
  return `${value.x ?? 0} ${value.y ?? 0} ${value.blur ?? 0} ${value.spread ?? 0} ${color}`;
}

function formatShadowColor(color, opacity = 1) {
  const rgb = hexToRgbTriplet(color)?.replaceAll(" ", ", ");
  if (!rgb) return color;
  return `rgba(${rgb}, ${opacity})`;
}

function isShadowObject(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.hasOwn(value, "color") &&
      Object.hasOwn(value, "blur"),
  );
}

function createTokenGetter(model, target = null) {
  const values = new Map(
    model.tokens.map((token) => [
      token.path.join("."),
      getResolvedValueForTarget(token, target),
    ]),
  );
  return (path) => {
    if (!values.has(path)) throw new Error(`Missing token: ${path}`);
    return values.get(path);
  };
}

function getResolvedValueForTarget(token, target) {
  if (!target) return token.resolvedValue;
  const targets = token.extensions?.lumoralingo?.targets;
  if (targets && Object.hasOwn(targets, target)) return targets[target];
  return token.resolvedValue;
}

function createTokenLookup(model) {
  const values = new Map(
    model.tokens.map((token) => [token.path.join("."), token]),
  );
  return (path) => {
    const token = values.get(path);
    if (!token) throw new Error(`Missing token: ${path}`);
    return token;
  };
}

function buildComponentStyleObject(model, prefix) {
  const prefixParts = prefix.split(".");
  const styles = {};
  for (const token of model.tokens) {
    if (!startsWithPath(token.path, prefixParts)) continue;
    const rest = token.path.slice(prefixParts.length);
    if (rest.length !== 2) continue;
    const [styleName, rawProperty] = rest;
    const property = normalizeStyleProperty(rawProperty);
    styles[styleName] ??= {};
    styles[styleName][property] = formatStyleToken(token);
  }
  return styles;
}

function formatStyleToken(token) {
  const opacity = token.extensions?.lumoralingo?.opacity;
  if (token.type === "color" && typeof opacity === "number") {
    const rgb = hexToRgbTriplet(token.resolvedValue)?.replaceAll(" ", ", ");
    if (!rgb) return formatCssValue(token.resolvedValue);
    return `rgba(${rgb}, ${opacity})`;
  }
  return token.resolvedValue;
}

function normalizeStyleProperty(property) {
  if (property === "border") return "borderColor";
  if (property === "borderBottom") return "borderBottomColor";
  if (property === "background") return "backgroundColor";
  if (property === "text") return "textColor";
  return property;
}

function normalizeShadowOffsets(styles) {
  for (const style of Object.values(styles)) {
    if (
      Object.hasOwn(style, "shadowOffsetWidth") ||
      Object.hasOwn(style, "shadowOffsetHeight")
    ) {
      style.shadowOffset = {
        width: style.shadowOffsetWidth ?? 0,
        height: style.shadowOffsetHeight ?? 0,
      };
      delete style.shadowOffsetWidth;
      delete style.shadowOffsetHeight;
    }
  }
}

function startsWithPath(pathParts, prefixParts) {
  return prefixParts.every((part, index) => pathParts[index] === part);
}

function assertNoDuplicateTokenPaths(tokens) {
  const seen = new Map();
  for (const token of tokens) {
    const key = token.path.join(".");
    if (seen.has(key)) {
      throw new Error(
        `Duplicate token path: ${key} in ${seen.get(key)} and ${token.source}`,
      );
    }
    seen.set(key, token.source);
  }
}

function resolveTokenValue(token, byName, stack = []) {
  const aliasPath = getAliasPath(token.value);
  if (!aliasPath) return resolveCompositeTokenValue(token.value, byName, stack);
  if (stack.includes(aliasPath)) {
    throw new Error(
      `Circular token alias: ${[...stack, aliasPath].join(" -> ")}`,
    );
  }
  const target = byName.get(aliasPath);
  if (!target) throw new Error(`Missing token alias target: ${aliasPath}`);
  return resolveTokenValue(target, byName, [...stack, token.path.join(".")]);
}

function resolveCompositeTokenValue(value, byName, stack) {
  const aliasPath = getAliasPath(value);
  if (aliasPath) {
    if (stack.includes(aliasPath)) {
      throw new Error(`Circular token alias: ${[...stack, aliasPath].join(" -> ")}`);
    }
    const target = byName.get(aliasPath);
    if (!target) throw new Error(`Missing token alias target: ${aliasPath}`);
    return resolveTokenValue(target, byName, stack);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveCompositeTokenValue(item, byName, stack));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        resolveCompositeTokenValue(item, byName, stack),
      ]),
    );
  }
  return value;
}

function getAliasPath(value) {
  if (typeof value !== "string") return null;
  const match = value.match(ALIAS_RE);
  return match?.[1] ?? null;
}

function isComponentColorToken(token) {
  return token.path[0] === "component" && token.type === "color";
}

function isSemanticToken(token) {
  return token.source.startsWith("tokens/semantic/");
}

function isPrimitiveAlias(aliasPath, byName) {
  if (!aliasPath) return false;
  const target = byName.get(aliasPath);
  return Boolean(target?.source?.startsWith("tokens/primitive/"));
}

function isSemanticAlias(aliasPath) {
  const [namespace, group] = aliasPath.split(".");
  if (namespace !== "color") return true;
  return !["core", "neutral", "palette"].includes(group);
}

async function validateMigrationAllowlist(root) {
  const allowlistPath = join(root, "token-migration-allowlist.json");
  if (!existsSync(allowlistPath)) return;
  const allowlist = JSON.parse(await readFile(allowlistPath, "utf8"));
  if (allowlist.version !== 1) {
    throw new Error("token migration allowlist version must be 1");
  }
  if (!Array.isArray(allowlist.entries)) {
    throw new Error("token migration allowlist entries must be an array");
  }
  for (const [index, entry] of allowlist.entries.entries()) {
    validateMigrationAllowlistEntry(entry, index);
  }
  const dates = [allowlist.expiresAfter, ...(allowlist.entries ?? []).map((entry) => entry.removeBy)];
  const now = new Date();
  for (const date of dates) {
    if (!date) continue;
    const expiresAt = new Date(`${date}T23:59:59.999Z`);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt < now) {
      throw new Error(`token migration allowlist expired: ${date}`);
    }
  }
}

function validateMigrationAllowlistEntry(entry, index) {
  for (const field of ["path", "pattern", "reason", "owner", "removeBy"]) {
    if (typeof entry?.[field] !== "string" || entry[field].trim().length === 0) {
      throw new Error(
        `token migration allowlist entry missing ${field}: entries[${index}]`,
      );
    }
  }
  if (
    Object.hasOwn(entry, "allowedCount") &&
    (!Number.isInteger(entry.allowedCount) || entry.allowedCount < 0)
  ) {
    throw new Error(
      `token migration allowlist entry allowedCount must be a non-negative integer: entries[${index}]`,
    );
  }
  if (entry.pattern === "hardcoded-color" && !Number.isInteger(entry.allowedCount)) {
    throw new Error(
      `token migration allowlist entry missing allowedCount for hardcoded-color: entries[${index}]`,
    );
  }
}

async function validateTokenDirectories(tokensRoot) {
  const allowed = new Set([...EDITABLE_TOKEN_ROOTS, "legacy"]);
  const entries = await safeReaddir(tokensRoot, { withFileTypes: true });
  const unexpected = entries
    .filter((entry) => entry.isDirectory() && !allowed.has(entry.name))
    .map((entry) => entry.name);
  if (unexpected.length > 0) {
    throw new Error(
      `unexpected token directories: ${unexpected.join(", ")}. Use tokens/{primitive,semantic,component} or tokens/legacy/cyber-noir`,
    );
  }

  const legacyRoot = join(tokensRoot, "legacy");
  if (!existsSync(legacyRoot)) return;

  const legacyEntries = await safeReaddir(legacyRoot, { withFileTypes: true });
  const legacyRootFiles = legacyEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name);
  if (legacyRootFiles.length > 0) {
    throw new Error(
      `legacy token JSON files must live under tokens/legacy/cyber-noir: ${legacyRootFiles.join(", ")}`,
    );
  }

  const unexpectedLegacyDirs = legacyEntries
    .filter((entry) => entry.isDirectory() && entry.name !== "cyber-noir")
    .map((entry) => entry.name);
  if (unexpectedLegacyDirs.length > 0) {
    throw new Error(
      `unexpected legacy token directories: ${unexpectedLegacyDirs.join(", ")}. Only tokens/legacy/cyber-noir is allowed`,
    );
  }
}

function collectTokenLeaves(node, pathParts, source, tokens) {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  if (Object.hasOwn(node, "$value")) {
    tokens.push({
      path: pathParts,
      value: node.$value,
      type: node.$type ?? "unknown",
      description: node.$description,
      source,
      extensions: node.$extensions ?? {},
    });
  }
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("$")) continue;
    collectTokenLeaves(value, [...pathParts, key], source, tokens);
  }
}

async function collectJsonFiles(directory, files) {
  for (const entry of await safeReaddir(directory, { withFileTypes: true })) {
    const filePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectJsonFiles(filePath, files);
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(filePath);
    }
  }
}

async function safeReaddir(directory, options) {
  if (!existsSync(directory)) return [];
  return readdir(directory, options);
}

function stringifyForJs(value) {
  return JSON.stringify(value, null, 2).replace(
    /"([^"\\]*(?:\\.[^"\\]*)*)":/g,
    (_, key) => {
      return /^[A-Za-z_$][\w$]*$/.test(key) ? `${key}:` : `"${key}":`;
    },
  );
}

function normalizePath(value) {
  return value.split(sep).join("/");
}

function pathToCssVarName(path) {
  return path.split(".").join("-");
}
