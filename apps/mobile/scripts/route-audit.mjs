import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = "app";
const EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);
const TEST_FILE_RE = /(?:^|[.\-/])(test|spec)\.[jt]sx?$/;
const VITEST_IMPORT_RE =
  /(?:import\s+(?:type\s+)?[^;]*\s+from\s+["']vitest["']|import\s+["']vitest["']|require\(["']vitest["']\))/;
const STACK_SCREEN_NAME_RE = /<Stack\.Screen\b[^>]*\bname=["']([^"']+)["'][^>]*>/g;
const LARGE_ROUTE_WARNING_LINES = 500;

function normalize(filePath) {
  return filePath.split(path.sep).join("/");
}

function countLines(text) {
  if (!text) {
    return 0;
  }
  return text.split(/\r?\n/).length;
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

function getRouteName(relAppPath) {
  const ext = path.extname(relAppPath);
  const withoutExt = normalize(relAppPath.slice(0, -ext.length));
  const basename = path.basename(withoutExt);
  const dirname = normalize(path.dirname(withoutExt));

  if (basename === "_layout") {
    return dirname === "." ? "" : dirname;
  }

  return withoutExt;
}

function getRouteNames(root, files) {
  const routeNames = new Set();
  const appRoot = path.join(root, APP_DIR);

  for (const absPath of files) {
    const relAppPath = normalize(path.relative(appRoot, absPath));
    const routeName = getRouteName(relAppPath);

    if (routeName) {
      routeNames.add(routeName);
    }
  }

  return routeNames;
}

function resolveScreenName(relAppPath, screenName) {
  const dirname = normalize(path.dirname(relAppPath));
  if (dirname === ".") {
    return screenName;
  }

  return `${dirname}/${screenName}`;
}

export function auditRoutes({ root = process.cwd() } = {}) {
  const files = [];
  const errors = [];
  const warnings = [];
  const appRoot = path.join(root, APP_DIR);

  walk(appRoot, files);
  const routeNames = getRouteNames(root, files);

  for (const absPath of files) {
    const relPath = normalize(path.relative(root, absPath));
    const relAppPath = normalize(path.relative(appRoot, absPath));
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

    for (const match of text.matchAll(STACK_SCREEN_NAME_RE)) {
      const screenName = match[1];
      const resolvedScreenName = resolveScreenName(relAppPath, screenName);

      if (!routeNames.has(screenName) && !routeNames.has(resolvedScreenName)) {
        errors.push(
          `${relPath}: Stack.Screen name "${screenName}" does not match an app route file or nested layout`,
        );
      }
    }

    const lineCount = countLines(text);
    if (lineCount > LARGE_ROUTE_WARNING_LINES) {
      warnings.push(
        `${relPath}: route file has ${lineCount} lines; keep app/ thin and move screen logic under src/features/`,
      );
    }
  }

  return { checkedFiles: files.length, errors, warnings };
}

function runCli() {
  const result = auditRoutes();

  console.log(`[route-audit] scanned ${result.checkedFiles} route files under app/`);

  if (result.warnings.length > 0) {
    console.warn("[route-audit] warnings:");
    for (const warning of result.warnings) {
      console.warn(`  - ${warning}`);
    }
  }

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
