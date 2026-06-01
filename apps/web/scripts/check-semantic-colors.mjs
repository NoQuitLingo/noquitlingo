import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";

const projectRoot = process.cwd();
const sourceDirs = ["src", ".storybook"];
const extraProjectFiles = ["vite.config.js", "tailwind.config.js"];
const includeExt = new Set([".ts", ".tsx", ".js", ".jsx", ".css"]);

const legacyColorClassPattern =
  /\b(?:text|bg|border|ring|from|via|to|shadow|fill|stroke)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?(?:\/\d{1,3})?\b/g;
const legacyUndefinedClassPattern =
  /\b(?:bg-canvas-dark|text-ink(?:-muted)?|border-ink|bg-ink|text-muted-foreground|category-green)(?:\/\d{1,3})?\b/g;
const numericRgbPattern = /rgba?\(\s*\d/gi;
const hexColorPattern = /(?<!&)#[0-9a-f]{3,8}\b/gi;
const directPrimitiveTokenPattern =
  /\bprimitiveColorTokens\b|--color-(?:core|neutral|brand|hue|alpha|palette)-/g;
const directEngineeringTokenPattern =
  /\bengineering\.[A-Za-z0-9_.-]+|--engineering-[A-Za-z0-9_-]+/g;
const generatedTokenImportPattern =
  /@lumoralingo\/ui-tokens\/generated\/(?:docs|rn|nativewind|js|ts)(?:[\/'"]|\b)/g;

const directTokenConsumerAllowlist = [
  /^src\/stories\//,
  /^src\/styles\/generatedTokenIntegration\.test\.ts$/,
  /^\.storybook\//,
  /^vite\.config\.js$/,
  /^tailwind\.config\.js$/,
];

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolutePath)));
      continue;
    }

    const ext = path.extname(entry.name).toLowerCase();
    if (includeExt.has(ext)) {
      files.push(absolutePath);
    }
  }

  return files;
}

function collectMatches(lines, regex, filePath, rule, options = {}) {
  const issues = [];
  const { allowInRoot = false } = options;
  let inRootBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;

    if (allowInRoot) {
      if (line.includes(":root") && line.includes("{")) {
        inRootBlock = true;
      }
      if (inRootBlock && line.includes("}")) {
        const braceOnly = line.trim() === "}";
        if (braceOnly) {
          inRootBlock = false;
        }
      }
    }

    regex.lastIndex = 0;
    const matches = line.match(regex);
    if (!matches || matches.length === 0) continue;

    if (allowInRoot && inRootBlock) {
      continue;
    }

    issues.push({
      filePath,
      lineNumber,
      rule,
      snippet: line.trim(),
      matches: Array.from(new Set(matches)).join(", "),
    });
  }

  return issues;
}

function isAllowlistedDirectTokenConsumer(relPath) {
  return directTokenConsumerAllowlist.some((re) => re.test(relPath));
}

async function main() {
  const files = [
    ...(await Promise.all(
      sourceDirs
        .map((dir) => path.resolve(projectRoot, dir))
        .filter((dir) => existsSync(dir))
        .map((dir) => listFiles(dir)),
    )).flat(),
    ...extraProjectFiles
      .map((file) => path.resolve(projectRoot, file))
      .filter((file) => existsSync(file)),
  ];
  const issues = [];

  for (const absolutePath of files) {
    const relPath = path
      .relative(process.cwd(), absolutePath)
      .replace(/\\/g, "/");
    const content = await readFile(absolutePath, "utf8");
    const lines = content.split(/\r?\n/);
    const isCss = relPath.endsWith(".css");
    const allowRoot = relPath === "src/index.css";

    issues.push(
      ...collectMatches(
        lines,
        legacyColorClassPattern,
        relPath,
        "legacy-color-class",
      ),
      ...collectMatches(
        lines,
        legacyUndefinedClassPattern,
        relPath,
        "legacy-undefined-class",
      ),
      ...collectMatches(lines, numericRgbPattern, relPath, "numeric-rgb", {
        allowInRoot: isCss && allowRoot,
      }),
      ...collectMatches(lines, hexColorPattern, relPath, "hex-literal", {
        allowInRoot: isCss && allowRoot,
      }),
    );

    if (!isAllowlistedDirectTokenConsumer(relPath)) {
      issues.push(
        ...collectMatches(
          lines,
          directPrimitiveTokenPattern,
          relPath,
          "direct-primitive-token",
        ),
        ...collectMatches(
          lines,
          directEngineeringTokenPattern,
          relPath,
          "direct-engineering-token",
        ),
        ...collectMatches(
          lines,
          generatedTokenImportPattern,
          relPath,
          "direct-generated-token-import",
        ),
      );
    }
  }

  if (issues.length === 0) {
    process.stdout.write("Semantic color guard passed.\n");
    return;
  }

  process.stderr.write(
    `Semantic color guard failed with ${issues.length} issue(s):\n`,
  );
  for (const issue of issues) {
    process.stderr.write(
      `- ${issue.filePath}:${issue.lineNumber} [${issue.rule}] ${issue.matches}\n  ${issue.snippet}\n`,
    );
  }
  process.exit(1);
}

main().catch((error) => {
  process.stderr.write(`Semantic color guard error: ${String(error)}\n`);
  process.exit(1);
});
