import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import ts from "typescript";

import { packageRoot } from "./catalog-utils.mjs";

const repositoryRoot = path.resolve(packageRoot, "..", "..");
const sourceRoots = [
  "apps/web/src",
  "apps/mobile/app",
  "apps/mobile/src",
  "apps/desktop/src",
  "packages/shared/src",
];

const sourceExtensions = new Set([".js", ".jsx", ".ts", ".tsx"]);
const excludedPathPattern =
  /(?:^|\/)(?:__tests__|e2e|jest-spike|maestro|stories|storybook|test|tests)(?:\/|$)|\.(?:behavior\.)?(?:jest\.)?(?:spec|test|stories)\.[^.]+$|\.d\.ts$|\.generated\.[^.]+$|(?:^|\/)generated(?:\/|$)/i;

const visibleAttributeNames = new Set([
  "accessibilityHint",
  "accessibilityLabel",
  "alt",
  "aria-description",
  "aria-label",
  "cancelLabel",
  "confirmLabel",
  "description",
  "headerTitle",
  "label",
  "message",
  "placeholder",
  "summary",
  "title",
]);
const visiblePropertyNames = new Set([
  ...visibleAttributeNames,
  "emptyMessage",
  "errorMessage",
  "fallbackText",
  "loadingMessage",
  "subtitle",
]);
const visibleAssignmentNames = new Set([
  "accessibilityLabel",
  "innerText",
  "placeholder",
  "textContent",
  "title",
]);
const visibleCallNames = new Set([
  "alert",
  "confirm",
  "confirmNativeDialog",
  "notify",
  "prompt",
  "setError",
  "setErrorMessage",
  "setMessage",
  "setStatusMessage",
  "showNativeAlert",
  "showNativeNotice",
  "showToast",
  "toast",
]);
const intlConstructorNames = new Set([
  "Collator",
  "DateTimeFormat",
  "DisplayNames",
  "ListFormat",
  "NumberFormat",
  "PluralRules",
  "RelativeTimeFormat",
]);
const localeMethodNames = new Set([
  "localeCompare",
  "toLocaleDateString",
  "toLocaleString",
  "toLocaleTimeString",
]);

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

function normalizeText(value) {
  return value.replace(/\s+/g, " ").trim();
}

function looksLikeProductCopy(value) {
  const text = normalizeText(value);
  if (text.length < 2 || !/[A-Za-z\u3400-\u9fff]/u.test(text)) return false;
  if (/^(?:https?|wss?|file|data):/i.test(text)) return false;
  if (/^(?:\.\.?\/|\/api\/|[A-Za-z]:\\)/.test(text)) return false;
  if (/^[a-z0-9_.:/@#?&={}+-]+$/u.test(text) && !text.includes(" ")) {
    return false;
  }
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/u.test(text)) return false;
  if (/^[A-Z0-9_]{2,}$/u.test(text)) return false;
  return true;
}

function literalText(node, sourceFile) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) return node.getText(sourceFile);
  return null;
}

function propertyName(node) {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
  return "";
}

function callName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return "";
}

function nearestContext(node, sourceFile) {
  let current = node.parent;
  while (current) {
    if (
      (ts.isFunctionDeclaration(current) ||
        ts.isClassDeclaration(current) ||
        ts.isMethodDeclaration(current)) &&
      current.name
    ) {
      return propertyName(current.name);
    }
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name)) {
      return current.name.text;
    }
    if (ts.isSourceFile(current)) break;
    current = current.parent;
  }
  return path.basename(sourceFile.fileName);
}

function hashText(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 20);
}

async function listSourceFiles(rootPath) {
  const files = [];
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(directory, entry.name);
      const repositoryPath = toPosix(
        path.relative(repositoryRoot, absolutePath),
      );
      if (excludedPathPattern.test(repositoryPath)) continue;
      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (sourceExtensions.has(path.extname(entry.name))) {
        files.push(absolutePath);
      }
    }
  }
  await visit(rootPath);
  return files;
}

function scriptKind(filePath) {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".ts")) return ts.ScriptKind.TS;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function scanSourceFile(absolutePath, sourceText) {
  const repositoryPath = toPosix(path.relative(repositoryRoot, absolutePath));
  const sourceFile = ts.createSourceFile(
    absolutePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(absolutePath),
  );
  const findings = [];

  function addFinding(kind, text, node) {
    const normalized = normalizeText(text);
    if (!looksLikeProductCopy(normalized)) return;
    const line =
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1;
    findings.push({
      file: repositoryPath,
      kind,
      context: nearestContext(node, sourceFile),
      text: normalized,
      line,
    });
  }

  function visit(node) {
    if (ts.isJsxText(node)) {
      addFinding("jsx-text", node.text, node);
    } else if (ts.isJsxAttribute(node)) {
      const name = propertyName(node.name);
      if (visibleAttributeNames.has(name) && node.initializer) {
        if (ts.isStringLiteral(node.initializer)) {
          addFinding(`jsx-attribute:${name}`, node.initializer.text, node);
        } else if (
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression
        ) {
          const text = literalText(node.initializer.expression, sourceFile);
          if (text !== null) addFinding(`jsx-attribute:${name}`, text, node);
        }
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name);
      if (visiblePropertyNames.has(name)) {
        const text = literalText(node.initializer, sourceFile);
        if (text !== null) addFinding(`visible-property:${name}`, text, node);
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      visibleAssignmentNames.has(node.left.name.text)
    ) {
      const text = literalText(node.right, sourceFile);
      if (text !== null) {
        addFinding(`visible-assignment:${node.left.name.text}`, text, node);
      }
    } else if (ts.isCallExpression(node)) {
      const name = callName(node.expression);
      if (visibleCallNames.has(name)) {
        for (const argument of node.arguments) {
          const text = literalText(argument, sourceFile);
          if (text !== null) addFinding(`visible-call:${name}`, text, argument);
        }
      }
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        localeMethodNames.has(node.expression.name.text)
      ) {
        findings.push({
          file: repositoryPath,
          kind: `direct-locale-format:${node.expression.name.text}`,
          context: nearestContext(node, sourceFile),
          text: node.getText(sourceFile),
          line:
            sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
              .line + 1,
        });
      }
    } else if (
      ts.isNewExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "Intl" &&
      intlConstructorNames.has(node.expression.name.text)
    ) {
      findings.push({
        file: repositoryPath,
        kind: `direct-intl:${node.expression.name.text}`,
        context: nearestContext(node, sourceFile),
        text: node.getText(sourceFile),
        line:
          sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
            .line + 1,
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return findings;
}

function compactFindings(findings) {
  const entries = new Map();
  for (const finding of findings) {
    const textHash = hashText(finding.text);
    const fingerprint = [
      finding.file,
      finding.kind,
      finding.context,
      textHash,
    ].join("|");
    const current = entries.get(fingerprint);
    if (current) {
      current.count += 1;
      current.lines.push(finding.line);
    } else {
      entries.set(fingerprint, {
        fingerprint,
        file: finding.file,
        kind: finding.kind,
        context: finding.context,
        textHash,
        count: 1,
        lines: [finding.line],
        sample: finding.text.slice(0, 160),
      });
    }
  }
  return [...entries.values()].sort((left, right) =>
    left.fingerprint.localeCompare(right.fingerprint),
  );
}

async function collectFindings() {
  const staged = process.argv.includes("--staged");
  const files = [];
  if (staged) {
    const paths = execFileSync(
      "git",
      [
        "diff",
        "--cached",
        "--no-renames",
        "--diff-filter=ACMT",
        "--name-only",
        "-z",
        "--",
        ...sourceRoots,
      ],
      { cwd: repositoryRoot, encoding: "utf8" },
    );
    for (const file of paths.split("\0")) {
      if (
        sourceExtensions.has(path.extname(file)) &&
        !excludedPathPattern.test(file)
      )
        files.push(path.join(repositoryRoot, file));
    }
  } else {
    for (const sourceRoot of sourceRoots) {
      files.push(
        ...(await listSourceFiles(path.join(repositoryRoot, sourceRoot))),
      );
    }
  }
  files.sort();

  const findings = [];
  for (const file of files) {
    const source = staged
      ? execFileSync(
          "git",
          ["show", ":" + toPosix(path.relative(repositoryRoot, file))],
          {
            cwd: repositoryRoot,
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
          },
        )
      : await readFile(file, "utf8");
    findings.push(...scanSourceFile(file, source));
  }
  return { files, findings, entries: compactFindings(findings) };
}

function summarize(entries) {
  const files = new Set(entries.map((entry) => entry.file));
  const occurrences = entries.reduce((total, entry) => total + entry.count, 0);
  return { files: files.size, fingerprints: entries.length, occurrences };
}

function printReport(entries, heading = "Product-copy inventory") {
  const summary = summarize(entries);
  console.log(
    `${heading}: ${summary.occurrences} occurrences, ${summary.fingerprints} exact fingerprints, ${summary.files} files`,
  );
  const byFile = new Map();
  for (const entry of entries) {
    byFile.set(entry.file, (byFile.get(entry.file) ?? 0) + entry.count);
  }
  for (const [file, count] of [...byFile].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  )) {
    console.log(`${String(count).padStart(4)}  ${file}`);
  }
}

const { entries } = await collectFindings();

if (process.argv.includes("--details")) {
  printReport(entries);
  for (const entry of entries) {
    console.log(
      `${entry.file}:${entry.lines.join(",")} [${entry.kind}; ${entry.context}] ${entry.sample}${entry.count > 1 ? ` (+${entry.count - 1} matching occurrences)` : ""}`,
    );
  }
  process.exit(0);
}

if (process.argv.includes("--report")) {
  printReport(entries);
  process.exit(0);
}

if (entries.length > 0) {
  const summary = summarize(entries);
  console.error(
    `i18n product-copy guard failed: ${summary.occurrences} hard-coded occurrence${summary.occurrences === 1 ? "" : "s"} across ${summary.files} files.`,
  );
  for (const entry of entries.slice(0, 80)) {
    console.error(
      `- ${entry.file}:${entry.lines.join(",")} [${entry.kind}; ${entry.context}] ${entry.sample}${entry.count > 1 ? ` (+${entry.count - 1} matching occurrences)` : ""}`,
    );
  }
  if (entries.length > 80) {
    console.error(`- ...and ${entries.length - 80} more exact fingerprints`);
  }
  console.error("Move all product copy into a typed catalog.");
  process.exit(1);
}

console.log("i18n product-copy guard passed: no hard-coded product copy found");
