import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = "app";
const EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);
const TEST_FILE_RE = /(?:^|[.\-/])(test|spec)\.[jt]sx?$/;
const VITEST_IMPORT_RE =
  /(?:import\s+(?:type\s+)?[^;]*\s+from\s+["']vitest["']|import\s+["']vitest["']|require\(["']vitest["']\))/;

function normalize(filePath) {
  return filePath.split(path.sep).join("/");
}

function walk(dirPath, acc) {
  if (!fs.existsSync(dirPath)) {
    return;
  }

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const absPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      walk(absPath, acc);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (EXTENSIONS.has(path.extname(entry.name))) {
      acc.push(absPath);
    }
  }
}

export function auditRoutes({ root = process.cwd() } = {}) {
  const files = [];
  const errors = [];
  const appRoot = path.join(root, APP_DIR);

  walk(appRoot, files);

  for (const absPath of files) {
    const relPath = normalize(path.relative(root, absPath));
    const segments = relPath.split("/");
    const text = fs.readFileSync(absPath, "utf8");

    if (TEST_FILE_RE.test(relPath) || segments.includes("__tests__")) {
      errors.push(
        `${relPath}: test files must live outside app/ because Expo Router loads app/ as routes`,
      );
    }

    if (VITEST_IMPORT_RE.test(text)) {
      errors.push(`${relPath}: do not import vitest from route files`);
    }
  }

  return { checkedFiles: files.length, errors };
}

function runCli() {
  const result = auditRoutes();

  console.log(`[route-audit] scanned ${result.checkedFiles} route files under app/`);

  if (result.errors.length > 0) {
    console.error("[route-audit] failures:");
    for (const error of result.errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  console.log("[route-audit] route checks passed");
}

const isCli = process.argv[1]
  ? fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  : false;

if (isCli) {
  runCli();
}
