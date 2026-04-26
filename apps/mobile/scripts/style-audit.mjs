import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["app", "src"];
const EXTENSIONS = new Set([".ts", ".tsx"]);
const EXCLUDE_DIRS = new Set([
  "node_modules",
  ".expo",
  ".turbo",
  "dist",
  "build",
]);

const BORDER_ALPHA_CLASS_RE = /\bborder-[a-z0-9-]+\/\d+\b/g;
const BG_ALPHA_CLASS_RE = /\bbg-[a-z0-9-]+\/\d+\b/g;
const HARD_COLOR_RE =
  /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|rgba?\([^)]*\)/g;

const STRICT_NO_BORDER_ALPHA = [
  /app\/podcast\/.*\.tsx$/,
  /app\/podcast\/\[id\]\.tsx$/,
  /app\/\(tabs\)\/podcast\.tsx$/,
  /src\/components\/podcast\/PodcastDetailView\.tsx$/,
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

function top(items, n = 10) {
  return [...items].sort((a, b) => b.count - a.count).slice(0, n);
}

const files = [];
for (const rel of SCAN_DIRS) {
  const abs = path.join(ROOT, rel);
  if (fs.existsSync(abs)) {
    walk(abs, files);
  }
}

const borderAlphaReport = [];
const bgAlphaReport = [];
const hardColorReport = [];
const errors = [];

for (const absPath of files) {
  const text = fs.readFileSync(absPath, "utf8");
  const relPath = normalize(path.relative(ROOT, absPath));

  const borderAlphaCount = countMatches(text, BORDER_ALPHA_CLASS_RE);
  const bgAlphaCount = countMatches(text, BG_ALPHA_CLASS_RE);
  const hardColorCount = countMatches(text, HARD_COLOR_RE);

  if (borderAlphaCount > 0) {
    borderAlphaReport.push({ file: relPath, count: borderAlphaCount });
  }
  if (bgAlphaCount > 0) {
    bgAlphaReport.push({ file: relPath, count: bgAlphaCount });
  }
  if (hardColorCount > 0) {
    hardColorReport.push({ file: relPath, count: hardColorCount });
  }

  if (borderAlphaCount > 0 && isStrictNoBorderAlpha(relPath)) {
    errors.push(
      `${relPath}: found ${borderAlphaCount} border-*/xx utility classes in strict file`,
    );
  }
}

console.log("[style-audit] Mobile style consistency report");
console.log(
  `[style-audit] scanned ${files.length} files under ${SCAN_DIRS.join(", ")}`,
);
console.log(
  `[style-audit] files with border alpha classes: ${borderAlphaReport.length}`,
);
console.log(
  `[style-audit] files with bg alpha classes: ${bgAlphaReport.length}`,
);
console.log(
  `[style-audit] files with hardcoded color literals: ${hardColorReport.length}`,
);

const topBorder = top(borderAlphaReport, 8);
if (topBorder.length > 0) {
  console.log("[style-audit] top border alpha hotspots:");
  for (const item of topBorder) {
    console.log(`  - ${item.file} (${item.count})`);
  }
}

const topHardColors = top(hardColorReport, 8);
if (topHardColors.length > 0) {
  console.log("[style-audit] top hardcoded color hotspots:");
  for (const item of topHardColors) {
    console.log(`  - ${item.file} (${item.count})`);
  }
}

if (errors.length > 0) {
  console.error("[style-audit] strict failures:");
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log("[style-audit] strict checks passed");
