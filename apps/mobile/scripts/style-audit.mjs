import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCAN_DIRS = ["app", "src", ".rnstorybook"];
const EXTENSIONS = new Set([".ts", ".tsx"]);
const EXCLUDE_DIRS = new Set([
  "node_modules",
  ".expo",
  ".turbo",
  "dist",
  "build",
]);

const BORDER_ALPHA_CLASS_RE = /\bborder-[A-Za-z0-9-]+\/\d+\b/g;
const BG_ALPHA_CLASS_RE = /\bbg-[A-Za-z0-9-]+\/\d+\b/g;
const ALPHA_CLASS_RE = /\b(?:bg|border)-[A-Za-z0-9-]+\/\d+\b/g;
const HARD_COLOR_RE =
  /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|rgba?\([^)]*\)/g;
const NAMED_PALETTE_COLOR_CLASS_RE =
  /\b(?:bg|text|border)-(?:black|white|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?(?:\/\d+)?\b/g;
const GENERATED_TOKEN_IMPORT_RE =
  /@lumoralingo\/ui-tokens\/generated\/(?:rn|nativewind|docs|js|ts)(?:[\/'"]|\b)/g;
const STATIC_THEME_ALIAS_IMPORT_RE =
  /(?:import|export)\s*\{[^}]*\b(?:colorTokens|shadowTokens|surfaceStyles|floatingGlassSurfaceStyle|nativeWindFallbacks|statusStyles)\b[^}]*\}\s*from\s*["'][^"']*styles(?:\/(?:tokens|surfaces|status|nativeWindFallbacks))?["']/gs;
const DIRECT_PRIMITIVE_TOKEN_RE =
  /\bprimitiveColorTokens\b|--color-(?:core|neutral|brand|hue|alpha|palette)-/g;
const DIRECT_ENGINEERING_TOKEN_RE =
  /\bengineering\.[A-Za-z0-9_.-]+|--engineering-[A-Za-z0-9_-]+/g;
const PROHIBITED_DECORATIVE_ICON_RE = /\b(?:Sparkles|WandSparkles)\b/g;
const TEST_FILE_RE = /\.(?:test|spec)\.[tj]sx?$/;

const APPROVED_GENERATED_TOKEN_CONSUMERS = [
  /^\.rnstorybook\//,
  /^src\/storybook\//,
  /^src\/styles\/generatedTokenIntegration\.test\.ts$/,
  /^src\/styles\/tokens\.ts$/,
  /^src\/styles\/surfaces\.ts$/,
  /^src\/styles\/status\.ts$/,
  /^src\/styles\/nativeWindFallbacks\.ts$/,
];

const APPROVED_DIRECT_TOKEN_CONSUMERS = [
  /^\.rnstorybook\//,
  /^src\/storybook\//,
  /^src\/styles\//,
];

const STRICT_NO_BORDER_ALPHA = [
  /app\/podcast\/.*\.tsx$/,
  /app\/podcast\/\[id\]\.tsx$/,
  /app\/\(tabs\)\/podcast\.tsx$/,
  /src\/components\/podcast\/PodcastDetailView\.tsx$/,
];

const STRICT_NO_ALPHA = [
  /src\/features\/reading\/native\/.*\.tsx$/,
  /src\/components\/podcast\/PodcastDetailView\.tsx$/,
];

const HIGH_RISK_ALPHA = [
  /app\/audiobook\/.*\.tsx$/,
  /app\/player\/.*\.tsx$/,
  /app\/reading\/.*\.tsx$/,
  /src\/features\/player\/.*\.tsx$/,
];

function walk(dirPath, acc) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) {
        continue;
      }
      walk(path.join(dirPath, entry.name), acc);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const ext = path.extname(entry.name);
    if (!EXTENSIONS.has(ext)) {
      continue;
    }

    acc.push(path.join(dirPath, entry.name));
  }
}

function normalize(filePath) {
  return filePath.split(path.sep).join("/");
}

function countMatches(text, re) {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

function isStrictNoBorderAlpha(relPath) {
  return STRICT_NO_BORDER_ALPHA.some((re) => re.test(relPath));
}

function isStrictNoAlpha(relPath) {
  return STRICT_NO_ALPHA.some((re) => re.test(relPath));
}

function isHighRiskAlpha(relPath) {
  return HIGH_RISK_ALPHA.some((re) => re.test(relPath));
}

function isTestFile(relPath) {
  return TEST_FILE_RE.test(relPath);
}

function isApprovedGeneratedTokenConsumer(relPath) {
  return APPROVED_GENERATED_TOKEN_CONSUMERS.some((re) => re.test(relPath));
}

function isApprovedDirectTokenConsumer(relPath) {
  return (
    isTestFile(relPath) ||
    APPROVED_DIRECT_TOKEN_CONSUMERS.some((re) => re.test(relPath))
  );
}

function top(items, n = 10) {
  return [...items].sort((a, b) => b.count - a.count).slice(0, n);
}

export function auditStyles({
  root = process.cwd(),
  scanDirs = SCAN_DIRS,
} = {}) {
  const files = [];
  for (const rel of scanDirs) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) {
      walk(abs, files);
    }
  }

  const borderAlphaReport = [];
  const bgAlphaReport = [];
  const hardColorReport = [];
  const testHardColorReport = [];
  const namedPaletteColorReport = [];
  const errors = [];

  for (const absPath of files) {
    const text = fs.readFileSync(absPath, "utf8");
    const relPath = normalize(path.relative(root, absPath));

    const borderAlphaCount = countMatches(text, BORDER_ALPHA_CLASS_RE);
    const bgAlphaCount = countMatches(text, BG_ALPHA_CLASS_RE);
    const alphaCount = countMatches(text, ALPHA_CLASS_RE);
    const hardColorCount = countMatches(text, HARD_COLOR_RE);
    const generatedTokenImportCount = countMatches(
      text,
      GENERATED_TOKEN_IMPORT_RE,
    );
    const staticThemeAliasImportCount = countMatches(
      text,
      STATIC_THEME_ALIAS_IMPORT_RE,
    );
    const directPrimitiveTokenCount = countMatches(
      text,
      DIRECT_PRIMITIVE_TOKEN_RE,
    );
    const directEngineeringTokenCount = countMatches(
      text,
      DIRECT_ENGINEERING_TOKEN_RE,
    );
    // Preserve the organizer's original action icon and its test mocks only.
    const prohibitedDecorativeIconCount = (
      text.match(PROHIBITED_DECORATIVE_ICON_RE) ?? []
    ).filter(
      (icon) =>
        icon !== "WandSparkles" ||
        ![
          "src/features/sources/screens/LibraryCollectionOrganizerSurface.tsx",
          "src/features/sources/screens/LibraryCollectionOrganizer.jest.test.tsx",
          "src/features/sources/screens/BooksLibraryScreen.behavior.test.tsx",
        ].includes(relPath),
    ).length;
    const namedPaletteColorCount = isTestFile(relPath)
      ? 0
      : countMatches(text, NAMED_PALETTE_COLOR_CLASS_RE);

    if (borderAlphaCount > 0) {
      borderAlphaReport.push({ file: relPath, count: borderAlphaCount });
    }
    if (bgAlphaCount > 0) {
      bgAlphaReport.push({ file: relPath, count: bgAlphaCount });
    }
    if (hardColorCount > 0) {
      const report = isTestFile(relPath)
        ? testHardColorReport
        : hardColorReport;
      report.push({ file: relPath, count: hardColorCount });
    }
    if (namedPaletteColorCount > 0) {
      namedPaletteColorReport.push({
        file: relPath,
        count: namedPaletteColorCount,
      });
    }

    if (
      generatedTokenImportCount > 0 &&
      !isApprovedGeneratedTokenConsumer(relPath)
    ) {
      errors.push(
        `${relPath}: found ${generatedTokenImportCount} direct generated token import(s); use approved style wrappers instead`,
      );
    }

    if (staticThemeAliasImportCount > 0) {
      errors.push(
        `${relPath}: found ${staticThemeAliasImportCount} default-theme style alias import(s); use useMobileTheme, useThemedStyles, or an explicit *ByTheme map`,
      );
    }

    if (
      directPrimitiveTokenCount > 0 &&
      !isApprovedDirectTokenConsumer(relPath)
    ) {
      errors.push(
        `${relPath}: found ${directPrimitiveTokenCount} direct primitive token reference(s); product UI must use semantic/component tokens`,
      );
    }

    if (
      directEngineeringTokenCount > 0 &&
      !isApprovedDirectTokenConsumer(relPath)
    ) {
      errors.push(
        `${relPath}: found ${directEngineeringTokenCount} direct engineering token reference(s); use approved wrappers instead`,
      );
    }

    if (prohibitedDecorativeIconCount > 0) {
      errors.push(
        `${relPath}: found ${prohibitedDecorativeIconCount} prohibited sparkle icon reference(s); choose a semantic icon for the action or content`,
      );
    }

    if (borderAlphaCount > 0 && isStrictNoBorderAlpha(relPath)) {
      errors.push(
        `${relPath}: found ${borderAlphaCount} border-*/xx utility classes in strict file`,
      );
    }

    if (alphaCount > 0 && isStrictNoAlpha(relPath)) {
      errors.push(
        `${relPath}: found ${alphaCount} bg/border alpha utility classes in strict file`,
      );
    }

    if (alphaCount > 0 && isHighRiskAlpha(relPath)) {
      errors.push(
        `${relPath}: found ${alphaCount} bg/border alpha utility classes in high-risk surface; use an explicit RN StyleSheet or nativeWindFallbacks`,
      );
    }

    if (hardColorCount > 0 && !isTestFile(relPath)) {
      errors.push(
        `${relPath}: found ${hardColorCount} hardcoded color literal(s); use generated semantic/component ui-tokens or approved style wrappers`,
      );
    }

    if (namedPaletteColorCount > 0) {
      errors.push(
        `${relPath}: found ${namedPaletteColorCount} named palette color utility class(es); use generated ui-tokens, colorTokens, or nativeWindFallbacks`,
      );
    }
  }

  return {
    checkedFiles: files.length,
    borderAlphaReport,
    bgAlphaReport,
    hardColorReport,
    testHardColorReport,
    namedPaletteColorReport,
    errors,
  };
}

function runCli() {
  const result = auditStyles();

  console.log("[style-audit] Mobile style consistency report");
  console.log(
    `[style-audit] scanned ${result.checkedFiles} files under ${SCAN_DIRS.join(", ")}`,
  );
  console.log(
    `[style-audit] files with border alpha classes: ${result.borderAlphaReport.length}`,
  );
  console.log(
    `[style-audit] files with bg alpha classes: ${result.bgAlphaReport.length}`,
  );
  console.log(
    `[style-audit] production files with hardcoded color literals: ${result.hardColorReport.length}`,
  );
  console.log(
    `[style-audit] test files with literal color expectations: ${result.testHardColorReport.length}`,
  );
  console.log(
    `[style-audit] files with named palette color utilities: ${result.namedPaletteColorReport.length}`,
  );

  const topBorder = top(result.borderAlphaReport, 8);
  if (topBorder.length > 0) {
    console.log("[style-audit] top border alpha hotspots:");
    for (const item of topBorder) {
      console.log(`  - ${item.file} (${item.count})`);
    }
  }

  const topHardColors = top(result.hardColorReport, 8);
  if (topHardColors.length > 0) {
    console.log("[style-audit] top production hardcoded color hotspots:");
    for (const item of topHardColors) {
      console.log(`  - ${item.file} (${item.count})`);
    }
  }

  const topTestHardColors = top(result.testHardColorReport, 8);
  if (topTestHardColors.length > 0) {
    console.log("[style-audit] test-only literal color expectations:");
    for (const item of topTestHardColors) {
      console.log(`  - ${item.file} (${item.count})`);
    }
  }

  const topNamedPaletteColors = top(result.namedPaletteColorReport, 8);
  if (topNamedPaletteColors.length > 0) {
    console.log("[style-audit] top named palette color hotspots:");
    for (const item of topNamedPaletteColors) {
      console.log(`  - ${item.file} (${item.count})`);
    }
  }

  if (result.errors.length > 0) {
    console.error("[style-audit] strict failures:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log("[style-audit] strict checks passed");
}

const isCli = process.argv[1]
  ? fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  : false;

if (isCli) {
  runCli();
}
