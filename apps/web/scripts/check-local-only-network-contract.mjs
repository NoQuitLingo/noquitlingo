import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../../..");

const SOURCE_ROOTS = [
  path.join(repoRoot, "apps/web/src"),
  path.join(repoRoot, "packages/shared/src"),
];

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);
const TEST_FILE_PATTERN =
  /(\.(test|spec|stories)\.[jt]sx?$|\.behavior\.test\.[jt]sx?$)/i;

const FIRST_PARTY_API_HINTS = [
  "/api/",
  "resolveApiUrl(",
  "resolveBackendResourceUrl(",
];

const ALLOWLIST = [
  {
    file: "apps/web/src/views/auth/extensionAuthorization.ts",
    contains: "`/api/auth/extension/authorization-context${search}`",
    reason:
      "Extension request validation is cookie-free and pinned to the authorizing website; saved-account and Desktop Local-Only routing must not redirect it.",
  },
  {
    file: "apps/web/src/views/auth/extensionAuthorization.ts",
    contains: '"/api/auth/registration-status"',
    reason:
      "Extension sign-in must read signup policy from the authorizing website without cookies or a different saved account's backend routing.",
  },
  {
    file: "apps/web/src/views/auth/ExtensionAuthorizationPage.tsx",
    contains: '"/api/auth/extension/authorize"',
    reason:
      "Explicit extension approval stays on the authorizing website and manually attaches the guarded website Bearer; cookies and cross-backend routing are forbidden.",
  },
  {
    file: "apps/web/src/utils/analyticsTracker.ts",
    contains: 'resolveApiUrl("/api/analytics/events/batch")',
    reason:
      "Keepalive analytics flush cannot use async authFetch; Local-Only disables remote analytics and cloud mode adds Bearer manually.",
  },
  {
    file: "apps/web/src/utils/logBridge.ts",
    contains: "bridgeEndpoint",
    reason:
      "Log bridge ingress is unauthenticated and desktop uses IPC logging before backend fallback.",
  },
  {
    file: "apps/web/src/views/podcast/runPodcastLocalTranscriptionFlow.ts",
    contains: "/api/transcribe/jobs",
    reason:
      "Desktop-local transcription worker endpoint is selected by provider settings and is not the Lumora app API auth contract.",
  },
];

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

function toRepoPath(filePath) {
  return path.relative(repoRoot, filePath).replace(/\\/g, "/");
}

function lineNumberAt(content, index) {
  let line = 1;
  for (let offset = 0; offset < index; offset += 1) {
    if (content.charCodeAt(offset) === 10) {
      line += 1;
    }
  }
  return line;
}

function normalizeSnippet(value) {
  return value.replace(/\s+/g, " ").trim();
}

function findMatchingParen(content, openParenIndex) {
  let depth = 0;
  let quote = "";
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = openParenIndex; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];

    if (inLineComment) {
      if (char === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) {
        quote = "";
      }
      continue;
    }

    if (char === "/" && next === "/") {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") {
      depth += 1;
      continue;
    }
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return -1;
}

function splitFirstArgument(argumentList) {
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = 0; index < argumentList.length; index += 1) {
    const char = argumentList[index];
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) {
        quote = "";
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "{" || char === "[") {
      depth += 1;
      continue;
    }
    if (char === ")" || char === "}" || char === "]") {
      depth -= 1;
      continue;
    }
    if (char === "," && depth === 0) {
      return argumentList.slice(0, index);
    }
  }
  return argumentList;
}

function collectFirstPartyApiVariables(content) {
  const variables = new Set();
  const assignmentPattern =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*(?:\/api\/|resolveApiUrl\(|resolveBackendResourceUrl\()[^;\n]*)/g;

  let match = assignmentPattern.exec(content);
  while (match) {
    variables.add(match[1]);
    match = assignmentPattern.exec(content);
  }
  return variables;
}

function hasFirstPartyApiHint(firstArg, apiVariables) {
  if (FIRST_PARTY_API_HINTS.some((hint) => firstArg.includes(hint))) {
    return true;
  }
  const trimmed = firstArg.trim();
  return apiVariables.has(trimmed);
}

function findRawFirstPartyFetches(content) {
  const apiVariables = collectFirstPartyApiVariables(content);
  const findings = [];
  const fetchPattern = /\bfetch\s*\(/g;
  let match = fetchPattern.exec(content);
  while (match) {
    const openParenIndex = match.index + match[0].lastIndexOf("(");
    const closeParenIndex = findMatchingParen(content, openParenIndex);
    if (closeParenIndex < 0) {
      match = fetchPattern.exec(content);
      continue;
    }

    const argumentList = content.slice(openParenIndex + 1, closeParenIndex);
    const firstArg = splitFirstArgument(argumentList);
    if (hasFirstPartyApiHint(firstArg, apiVariables)) {
      findings.push({
        line: lineNumberAt(content, match.index),
        expression: normalizeSnippet(firstArg),
      });
    }
    fetchPattern.lastIndex = closeParenIndex + 1;
    match = fetchPattern.exec(content);
  }
  return findings;
}

function isAllowlisted(filePath, finding) {
  return ALLOWLIST.some(
    (entry) =>
      entry.file === filePath && finding.expression.includes(entry.contains),
  );
}

async function main() {
  const files = (
    await Promise.all(SOURCE_ROOTS.map((root) => collectSourceFiles(root)))
  ).flat();
  const violations = [];

  for (const file of files) {
    const relativePath = toRepoPath(file);
    const content = await readFile(file, "utf8");
    const findings = findRawFirstPartyFetches(content);
    for (const finding of findings) {
      if (!isAllowlisted(relativePath, finding)) {
        violations.push({ file: relativePath, ...finding });
      }
    }
  }

  if (violations.length === 0) {
    process.exit(0);
  }

  console.error(
    "[check-local-only-network-contract] Found raw first-party API fetch calls:",
  );
  for (const violation of violations) {
    console.error(
      ` - ${violation.file}:${violation.line} fetch(${violation.expression})`,
    );
  }
  console.error(
    "Use apps/web/src/api/auth.ts, @lumoralingo/api, or a centralized resource URL helper so Desktop Local-Only auth headers/fallbacks are preserved.",
  );
  console.error(
    "If a raw fetch is truly required, add a narrow allowlist entry with a reason in check-local-only-network-contract.mjs.",
  );
  process.exit(1);
}

main().catch((error) => {
  console.error("[check-local-only-network-contract] Failed to run:", error);
  process.exit(1);
});
