import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webRoot = path.resolve(__dirname, "..");
const srcRoot = path.join(webRoot, "src");

const ALLOWLIST = new Set([path.normalize("utils/mediaUrl.ts")]);

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);
const TEST_FILE_PATTERN = /\.(test|spec)\.[jt]sx?$/i;
const FORBIDDEN_PATTERN = /\/api\/content\/asset\?/g;

async function collectSourceFiles(dirPath) {
  const entries = await readdir(dirPath, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "__tests__"
    ) {
      continue;
    }

    const absolutePath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectSourceFiles(absolutePath)));
      continue;
    }

    if (!SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      continue;
    }
    if (TEST_FILE_PATTERN.test(entry.name)) {
      continue;
    }
    results.push(absolutePath);
  }
  return results;
}

function toRelativeSourcePath(filePath) {
  return path.normalize(path.relative(srcRoot, filePath));
}

function findForbiddenMatches(content) {
  const matches = [];
  FORBIDDEN_PATTERN.lastIndex = 0;
  let match = FORBIDDEN_PATTERN.exec(content);
  while (match) {
    matches.push(match.index);
    match = FORBIDDEN_PATTERN.exec(content);
  }
  return matches;
}

async function main() {
  const files = await collectSourceFiles(srcRoot);
  const violations = [];

  for (const file of files) {
    const relativePath = toRelativeSourcePath(file);
    if (ALLOWLIST.has(relativePath)) {
      continue;
    }

    const content = await readFile(file, "utf8");
    const matches = findForbiddenMatches(content);
    if (matches.length > 0) {
      violations.push(relativePath);
    }
  }

  if (violations.length === 0) {
    process.exit(0);
  }

  console.error(
    "[check-content-asset-url] Found hardcoded /api/content/asset usages outside mediaUrl.ts:",
  );
  for (const file of violations) {
    console.error(` - src/${file}`);
  }
  console.error(
    "Use buildContentAssetUrl(...) from src/utils/mediaUrl.ts instead.",
  );
  process.exit(1);
}

main().catch((error) => {
  console.error("[check-content-asset-url] Failed to run:", error);
  process.exit(1);
});
