import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const scriptDir = path
  .dirname(new URL(import.meta.url).pathname)
  .replace(/^\/(.:\/)/, "$1");
const repoRoot = path.resolve(scriptDir, "../../..");
const includeExt = new Set([".ts", ".tsx", ".js", ".jsx", ".css"]);

const legacyColorClassPattern =
  /\b(?:text|bg|border|ring|from|via|to|shadow|fill|stroke)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?(?:\/\d{1,3})?\b/g;
const legacyUndefinedClassPattern =
  /\b(?:bg-canvas-dark|text-ink(?:-muted)?|border-ink|bg-ink|text-muted-foreground|category-green)(?:\/\d{1,3})?\b/g;
const numericRgbPattern = /rgba?\(\s*\d/gi;
const rgbFallbackPattern =
  /--color-[a-z0-9-]+-rgb\s*,\s*\d{1,3}\s+\d{1,3}\s+\d{1,3}/gi;
const hexColorPattern = /(?<!&)#[0-9a-f]{3,8}\b/gi;
const directPrimitiveTokenPattern =
  /\bprimitiveColorTokens\b|--color-(?:core|neutral|brand|hue|alpha|palette)-/g;
const directEngineeringTokenPattern =
  /\bengineering\.[A-Za-z0-9_.-]+|--engineering-[A-Za-z0-9_-]+/g;
const generatedTokenImportPattern =
  /@noquitlingo\/ui-tokens\/generated\/(?:docs|rn|nativewind|js|ts)(?:[/'"]|\b)/g;

const scopes = {
  web: {
    root: "apps/web",
    sourceDirs: ["src", ".storybook"],
    extraFiles: ["vite.config.js", "tailwind.config.js"],
    allowRootCss: new Set(["src/index.css"]),
    directTokenConsumerAllowlist: [
      /^src\/stories\//,
      /^src\/styles\/generatedTokenIntegration\.test\.ts$/,
      /^\.storybook\//,
      /^vite\.config\.js$/,
      /^tailwind\.config\.js$/,
    ],
  },
  desktop: {
    root: "apps/desktop",
    sourceDirs: ["src"],
    extraFiles: ["electron.vite.config.ts"],
    allowRootCss: new Set(),
    directTokenConsumerAllowlist: [/^src\/main\/designTokens\.ts$/],
  },
};

function selectedScopes() {
  const scopeFlagIndex = process.argv.indexOf("--scope");
  if (scopeFlagIndex === -1) {
    return Object.entries(scopes);
  }

  const name = process.argv[scopeFlagIndex + 1];
  if (!name || !scopes[name]) {
    throw new Error(`Unknown color guard scope: ${name ?? "<missing>"}`);
  }

  return [[name, scopes[name]]];
}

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
      if (inRootBlock && line.trim() === "}") {
        inRootBlock = false;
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

function isAllowlistedDirectTokenConsumer(relPath, scopeConfig) {
  return scopeConfig.directTokenConsumerAllowlist.some((re) =>
    re.test(relPath),
  );
}

async function filesForScope(scopeConfig) {
  const scopeRoot = path.resolve(repoRoot, scopeConfig.root);
  const dirFiles = (
    await Promise.all(
      scopeConfig.sourceDirs
        .map((dir) => path.resolve(scopeRoot, dir))
        .filter((dir) => existsSync(dir))
        .map((dir) => listFiles(dir)),
    )
  ).flat();
  const extraFiles = scopeConfig.extraFiles
    .map((file) => path.resolve(scopeRoot, file))
    .filter((file) => existsSync(file));

  return [...dirFiles, ...extraFiles];
}

async function main() {
  const issues = [];

  for (const [scopeName, scopeConfig] of selectedScopes()) {
    const scopeRoot = path.resolve(repoRoot, scopeConfig.root);
    const files = await filesForScope(scopeConfig);

    for (const absolutePath of files) {
      const relPath = path
        .relative(scopeRoot, absolutePath)
        .replace(/\\/g, "/");
      const reportPath = `${scopeName}/${relPath}`;
      const content = await readFile(absolutePath, "utf8");
      const lines = content.split(/\r?\n/);
      const isCss = relPath.endsWith(".css");
      const allowRoot = scopeConfig.allowRootCss.has(relPath);

      issues.push(
        ...collectMatches(
          lines,
          legacyColorClassPattern,
          reportPath,
          "legacy-color-class",
        ),
        ...collectMatches(
          lines,
          legacyUndefinedClassPattern,
          reportPath,
          "legacy-undefined-class",
        ),
        ...collectMatches(lines, numericRgbPattern, reportPath, "numeric-rgb", {
          allowInRoot: isCss && allowRoot,
        }),
        ...collectMatches(
          lines,
          rgbFallbackPattern,
          reportPath,
          "numeric-rgb-fallback",
          {
            allowInRoot: isCss && allowRoot,
          },
        ),
        ...collectMatches(lines, hexColorPattern, reportPath, "hex-literal", {
          allowInRoot: isCss && allowRoot,
        }),
      );

      if (!isAllowlistedDirectTokenConsumer(relPath, scopeConfig)) {
        issues.push(
          ...collectMatches(
            lines,
            directPrimitiveTokenPattern,
            reportPath,
            "direct-primitive-token",
          ),
          ...collectMatches(
            lines,
            directEngineeringTokenPattern,
            reportPath,
            "direct-engineering-token",
          ),
          ...collectMatches(
            lines,
            generatedTokenImportPattern,
            reportPath,
            "direct-generated-token-import",
          ),
        );
      }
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
