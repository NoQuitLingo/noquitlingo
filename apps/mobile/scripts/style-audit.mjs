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
const DIRECT_PRIMITIVE_TOKEN_RE =
  /\bprimitiveColorTokens\b|--color-(?:core|neutral|brand|hue|alpha|palette)-/g;
const DIRECT_ENGINEERING_TOKEN_RE =
  /\bengineering\.[A-Za-z0-9_.-]+|--engineering-[A-Za-z0-9_-]+/g;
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

const HIGH_RISK_ALPHA_WARNING = [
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

function isHighRiskAlphaWarning(relPath) {
  return HIGH_RISK_ALPHA_WARNING.some((re) => re.test(relPath));
}

function isTestFile(relPath) {
  return TEST_FILE_RE.test(relPath);
}

function isApprovedGeneratedTokenConsumer(relPath) {
  return APPROVED_GENERATED_TOKEN_CONSUMERS.some((re) => re.test(relPath));
}

function isApprovedDirectTokenConsumer(relPath) {
  return isTestFile(relPath) || APPROVED_DIRECT_TOKEN_CONSUMERS.some((re) => re.test(relPath));
}

function top(items, n = 10) {
  return [...items].sort((a, b) => b.count - a.count).slice(0, n);
}

export function auditStyles({ root = process.cwd(), scanDirs = SCAN_DIRS } = {}) {
  const files = [];
  const allowlist = readMigrationAllowlist(root);
  for (const rel of scanDirs) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs)) {
      walk(abs, files);
    }
  }

  const borderAlphaReport = [];
  const bgAlphaReport = [];
  const hardColorReport = [];
  const namedPaletteColorReport = [];
  const warnings = [];
  const errors = [];

  for (const absPath of files) {
    const text = fs.readFileSync(absPath, "utf8");
    const relPath = normalize(path.relative(root, absPath));

    const borderAlphaCount = countMatches(text, BORDER_ALPHA_CLASS_RE);
    const bgAlphaCount = countMatches(text, BG_ALPHA_CLASS_RE);
    const alphaCount = countMatches(text, ALPHA_CLASS_RE);
    const hardColorCount = countMatches(text, HARD_COLOR_RE);
    const generatedTokenImportCount = countMatches(text, GENERATED_TOKEN_IMPORT_RE);
    const directPrimitiveTokenCount = countMatches(text, DIRECT_PRIMITIVE_TOKEN_RE);
    const directEngineeringTokenCount = countMatches(text, DIRECT_ENGINEERING_TOKEN_RE);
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
      hardColorReport.push({ file: relPath, count: hardColorCount });
    }
    if (namedPaletteColorCount > 0) {
      namedPaletteColorReport.push({
        file: relPath,
        count: namedPaletteColorCount,
      });
    }

    if (generatedTokenImportCount > 0 && !isApprovedGeneratedTokenConsumer(relPath)) {
      errors.push(
        `${relPath}: found ${generatedTokenImportCount} direct generated token import(s); use approved style wrappers instead`,
      );
    }

    if (directPrimitiveTokenCount > 0 && !isApprovedDirectTokenConsumer(relPath)) {
      errors.push(
        `${relPath}: found ${directPrimitiveTokenCount} direct primitive token reference(s); product UI must use semantic/component tokens`,
      );
    }

    if (directEngineeringTokenCount > 0 && !isApprovedDirectTokenConsumer(relPath)) {
      errors.push(
        `${relPath}: found ${directEngineeringTokenCount} direct engineering token reference(s); use approved wrappers instead`,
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

    if (alphaCount > 0 && isHighRiskAlphaWarning(relPath)) {
      if (isAllowlisted(allowlist, relPath, "alpha-utility")) {
        warnings.push(
          `${relPath}: found ${alphaCount} allowlisted bg/border alpha utility classes in high-risk surface`,
        );
      } else {
        errors.push(
          `${relPath}: found ${alphaCount} bg/border alpha utility classes in high-risk surface; add nativeWindFallbacks or allowlist existing debt`,
        );
      }
    }

    if (hardColorCount > 0) {
      const allowedCount = getAllowlistedCount(
        allowlist,
        relPath,
        "hardcoded-color",
      );
      if (allowedCount === null) {
        errors.push(
          `${relPath}: found ${hardColorCount} hardcoded color literal(s); use generated ui-tokens or add time-boxed migration allowlist`,
        );
      } else if (hardColorCount > allowedCount) {
        errors.push(
          `${relPath}: found ${hardColorCount} hardcoded color literal(s), allowlist permits ${allowedCount}; migrate new literals to generated ui-tokens`,
        );
      }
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
    namedPaletteColorReport,
    warnings,
    errors,
  };
}

function readMigrationAllowlist(root) {
  const candidates = [
    path.join(root, "token-migration-allowlist.json"),
    path.resolve(root, "../../packages/ui-tokens/token-migration-allowlist.json"),
  ];
  const allowlistPath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!allowlistPath) return { entries: [] };
  return JSON.parse(fs.readFileSync(allowlistPath, "utf8"));
}

function isAllowlisted(allowlist, relPath, pattern) {
  return (allowlist.entries ?? []).some(
    (entry) =>
      entry.pattern === pattern && pathMatches(entry.path, relPath),
  );
}

function getAllowlistedCount(allowlist, relPath, pattern) {
  const entry = (allowlist.entries ?? []).find(
    (candidate) =>
      candidate.pattern === pattern && pathMatches(candidate.path, relPath),
  );
  if (!entry || !Number.isInteger(entry.allowedCount)) return null;
  return entry.allowedCount;
}

function pathMatches(pattern, relPath) {
  if (pattern === relPath) return true;
  const regex = new RegExp(
    `^${pattern
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\\*\\\*/g, ".*")
      .replace(/\\\*/g, "[^/]*")}$`,
  );
  return regex.test(relPath);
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
    `[style-audit] files with hardcoded color literals: ${result.hardColorReport.length}`,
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
    console.log("[style-audit] top hardcoded color hotspots:");
    for (const item of topHardColors) {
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

  if (result.warnings.length > 0) {
    console.warn("[style-audit] warnings:");
    for (const warning of result.warnings) {
      console.warn(`  - ${warning}`);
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
