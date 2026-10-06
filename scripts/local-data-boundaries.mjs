#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  automaticScopes,
  consumerRoots,
  delegatedSeams,
  featureInventory,
  legacyExceptions,
  transportOwners,
  transportSymbols,
} from "./local-data-inventory.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(
  new URL("../packages/shared/package.json", import.meta.url),
);
const ts = require("typescript");
const normalize = (value) => value.replaceAll("\\", "/");
const globals = new Set([
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "MMKV",
  "AsyncStorage",
]);
const globalObjects = new Set(["window", "globalThis", "self", "global"]);
const authMethods = new Set([
  "getBaseUrl",
  "getSessionScope",
  // Auth-owned verified subject projection; no credentials or profile access.
  "getVerifiedLocalSubject",
  "captureRuntimeGuard",
  "captureLocalAdmissionGuard",
  "subscribeAccessToken",
  "getTokenClearReason",
]);
const storageModule =
  /(?:^|\/)(?:axios|expo-sqlite|@op-engineering\/op-sqlite|react-native-mmkv|expo-file-system|@react-native-async-storage\/async-storage|idb|fake-indexeddb|sqlite3|better-sqlite3)(?:$|\/)|^node:(?:fs|sqlite)/;
const script = (file, source) =>
  ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
const valueImports = (node) =>
  !node.importClause?.isTypeOnly &&
  (!node.importClause ||
    node.importClause.name ||
    ts.isNamespaceImport(node.importClause.namedBindings ?? {}) ||
    node.importClause.namedBindings?.elements.some((item) => !item.isTypeOnly));
const typeOnlyReference = (node) => {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isTypeNode(parent)) return true;
    // A cast may describe a type, but its value expression is still checked.
    if (ts.isExpression(parent) || ts.isStatement(parent)) return false;
  }
  return false;
};

/** Syntax-aware consumer check. Aliased imports, global/namespace access,
 * dynamic imports and re-exports are inspected; relative helpers are traversed
 * by auditBoundaries until a finite named ownership seam is reached. */
export function inspectSource(
  file,
  source,
  allowed = transportOwners[file] ?? [],
) {
  const tree = script(file, source),
    failures = [],
    dependencies = [];
  const aliases = new Set(globalObjects),
    authAliases = new Set();
  const report = (node, message) =>
    failures.push({
      file,
      line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
      message,
    });
  const module = (node, name, symbols = []) => {
    if (storageModule.test(name))
      report(node, `Raw transport/storage module: ${name}`);
    for (const symbol of symbols) {
      if (
        symbol === "*" &&
        (name.startsWith("@lumoralingo/api") ||
          name.startsWith("@lumoralingo/shared"))
      )
        report(node, `Unbounded namespace/default import: ${name}`);
      if (transportSymbols.has(symbol) && !allowed.includes(symbol))
        report(
          node,
          `Transport/storage symbol ${symbol} must stay in its registered owner`,
        );
    }
    if (name.startsWith(".")) dependencies.push(name);
    // Internal package paths are not public domain seams. Relative imports are
    // instead followed by the graph so a helper cannot hide a forbidden import.
    if (/^@lumoralingo\/(?:api|shared)\/(?:src|dist)\//.test(name))
      report(node, `Internal package bypass: ${name}`);
  };
  const collect = (node) => {
    if (ts.isImportDeclaration(node) && valueImports(node)) {
      const clause = node.importClause,
        bindings = clause?.namedBindings;
      const symbols = clause?.name ? ["*"] : [];
      if (bindings && ts.isNamespaceImport(bindings)) symbols.push("*");
      if (bindings && ts.isNamedImports(bindings))
        for (const item of bindings.elements) {
          if (item.isTypeOnly) continue;
          const name = (item.propertyName ?? item.name).text;
          symbols.push(name);
          if (name === "authService") authAliases.add(item.name.text);
        }
      module(node, node.moduleSpecifier.text, symbols);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isIdentifier(node.initializer)
    ) {
      if (aliases.has(node.initializer.text)) aliases.add(node.name.text);
      if (authAliases.has(node.initializer.text))
        authAliases.add(node.name.text);
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);
  const visit = (node) => {
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      !node.isTypeOnly
    ) {
      const exports = node.exportClause;
      const symbols =
        exports && ts.isNamedExports(exports)
          ? exports.elements
              .filter((item) => !item.isTypeOnly)
              .map((item) => (item.propertyName ?? item.name).text)
          : ["*"];
      module(node, node.moduleSpecifier.text, symbols);
      if (symbols.includes("authService"))
        report(node, "Auth service re-export hides its consumer capability");
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      const name = node.arguments[0];
      if (!name || !ts.isStringLiteralLike(name))
        report(node, "Computed import/require hides ownership");
      else {
        module(node, name.text);
        if (
          name.text.startsWith("@lumoralingo/api") ||
          name.text.startsWith("@lumoralingo/shared")
        )
          report(node, "Dynamic package import bypasses the named domain seam");
      }
    }
    if (ts.isIdentifier(node) && authAliases.has(node.text)) {
      const parent = node.parent;
      const receiver =
        (ts.isPropertyAccessExpression(parent) ||
          ts.isElementAccessExpression(parent)) &&
        parent.expression === node;
      const localAlias =
        ts.isVariableDeclaration(parent) &&
        ts.isIdentifier(parent.name) &&
        parent.initializer === node &&
        !parent.parent.parent.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        );
      if (
        !receiver &&
        !localAlias &&
        !ts.isImportSpecifier(parent) &&
        !(ts.isVariableDeclaration(parent) && parent.name === node)
      )
        report(node, "Auth service object escapes the named capability fence");
    }
    if (
      ts.isIdentifier(node) &&
      globals.has(node.text) &&
      !typeOnlyReference(node)
    ) {
      const parent = node.parent;
      const isKey =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        ((ts.isPropertyAssignment(parent) ||
          ts.isPropertySignature(parent) ||
          ts.isMethodDeclaration(parent)) &&
          parent.name === node) ||
        ts.isImportSpecifier(parent) ||
        ts.isExportSpecifier(parent);
      if (!isKey) report(node, `Raw ${node.text} reference`);
    }
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const receiver = node.expression;
      const property = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : ts.isStringLiteralLike(node.argumentExpression ?? {})
          ? node.argumentExpression.text
          : null;
      if (
        ts.isIdentifier(receiver) &&
        aliases.has(receiver.text) &&
        (property === null || globals.has(property))
      )
        report(node, "Raw/computed global transport or storage access");
      if (
        ts.isIdentifier(receiver) &&
        authAliases.has(receiver.text) &&
        (property === null ||
          (!authMethods.has(property) &&
            !allowed.includes(`authService.${property}`)))
      )
        report(
          node,
          "Auth credentials/HTTP are not a local consumer capability",
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  for (const diagnostic of tree.parseDiagnostics)
    report(
      tree,
      `Invalid source syntax: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`,
    );
  return { failures, dependencies: [...new Set(dependencies)] };
}

function files(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (
      ["node_modules", ".git", ".local", "dist", "generated"].includes(
        entry.name,
      )
    )
      return [];
    const path = resolve(directory, entry.name);
    return entry.isDirectory()
      ? files(path)
      : /\.[cm]?[jt]sx?$/.test(path) && !/\.(?:test|spec)\.|\.d\.ts$/.test(path)
        ? [path]
        : [];
  });
}
function resolveHelper(base, name, repo) {
  const target = resolve(dirname(resolve(repo, base)), name);
  const candidates = extname(target)
    ? [target]
    : [
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mjs",
        "/index.ts",
        "/index.tsx",
        "/index.js",
      ].map((suffix) => target + suffix);
  const found = candidates.find(existsSync);
  return found ? normalize(relative(repo, found)) : null;
}
export function auditBoundaries(
  repo = root,
  roots = consumerRoots,
  seams = delegatedSeams,
) {
  const queue = [...roots],
    visited = new Set(),
    failures = [];
  // The automatic scope is finite and deliberate, not an exclusion glob.
  for (const top of [
    "packages/shared/src/localData/features",
    "apps/web/src/views/pdf",
  ])
    for (const path of files(resolve(repo, top))) {
      const file = normalize(relative(repo, path));
      if (automaticScopes.some((prefix) => file.startsWith(prefix)))
        queue.push(file);
    }
  while (queue.length) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    if (!existsSync(resolve(repo, file))) {
      failures.push({
        file,
        line: 1,
        message: "Missing declared consumer/helper",
      });
      continue;
    }
    const result = inspectSource(
      file,
      readFileSync(resolve(repo, file), "utf8"),
    );
    failures.push(...result.failures);
    for (const dependency of result.dependencies) {
      // Asset/style imports are not executable transport helpers.
      if (/\.(?:css|json|png|jpg|svg|webp|woff2)$/.test(dependency)) continue;
      const helper = resolveHelper(file, dependency, repo);
      if (!helper)
        failures.push({
          file,
          line: 1,
          message: `Unresolved helper: ${dependency}`,
        });
      else if (helper.startsWith("../"))
        failures.push({ file, line: 1, message: "Helper leaves repository" });
      else if (!seams[helper]) queue.push(helper);
    }
  }
  return {
    failures,
    visited: [...visited],
    delegated: Object.keys(seams),
    legacyExceptions,
  };
}

// Read the actual registered literals without importing app code or running a
// declaration/runtime. Fail closed on computed/spread declarations.
function literal(node, constants, resolving = new Set()) {
  if (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node)
  )
    return literal(node.expression, constants, resolving);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node))
    return node.elements.map((item) => literal(item, constants, resolving));
  if (ts.isObjectLiteralExpression(node))
    return Object.fromEntries(
      node.properties.map((property) => {
        if (ts.isShorthandPropertyAssignment(property))
          return [
            property.name.text,
            literal(property.name, constants, resolving),
          ];
        if (
          !ts.isPropertyAssignment(property) ||
          !property.name ||
          (!ts.isIdentifier(property.name) &&
            !ts.isStringLiteralLike(property.name))
        )
          throw new Error("Computed feature property");
        return [
          property.name.text,
          literal(property.initializer, constants, resolving),
        ];
      }),
    );
  if (
    ts.isIdentifier(node) &&
    constants.has(node.text) &&
    !resolving.has(node.text)
  )
    return literal(
      constants.get(node.text),
      constants,
      new Set([...resolving, node.text]),
    );
  throw new Error("Nonliteral feature declaration");
}
export function readFeatureDeclarations(file, source) {
  const tree = script(file, source),
    constants = new Map(),
    declarations = new Map();
  for (const statement of tree.statements)
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer)
          constants.set(declaration.name.text, declaration.initializer);
      }
  for (const [name, value] of constants)
    if (
      ts.isCallExpression(value) &&
      ts.isIdentifier(value.expression) &&
      value.expression.text === "defineFeatureData" &&
      value.arguments.length === 1
    ) {
      declarations.set(name, literal(value.arguments[0], constants));
    }
  return declarations;
}
export function collectCoverage(repo = root) {
  const file = "packages/shared/src/localData/productRegistry.ts",
    tree = script(file, readFileSync(resolve(repo, file), "utf8"));
  const imports = new Map(),
    features = [],
    registeredNames = [];
  for (const node of tree.statements) {
    if (
      ts.isImportDeclaration(node) &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings)
    ) {
      for (const item of node.importClause.namedBindings.elements)
        imports.set(item.name.text, {
          module: node.moduleSpecifier.text,
          name: (item.propertyName ?? item.name).text,
        });
    }
    if (ts.isVariableStatement(node))
      for (const declaration of node.declarationList.declarations)
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === "productFeatureRegistry"
        ) {
          const init = declaration.initializer;
          if (
            !init ||
            !ts.isCallExpression(init) ||
            init.expression.getText(tree) !== "createFeatureRegistry" ||
            !ts.isArrayLiteralExpression(init.arguments[0])
          )
            throw new Error("Computed product registry");
          for (const item of init.arguments[0].elements) {
            if (!ts.isIdentifier(item))
              throw new Error("Computed registry member");
            registeredNames.push(item.text);
          }
        }
  }
  if (!registeredNames.length) throw new Error("Empty product registry");
  for (const name of registeredNames) {
    const binding = imports.get(name),
      path = binding && resolveHelper(file, binding.module, repo);
    if (!binding || !path) throw new Error(`Missing registry import: ${name}`);
    const feature = readFeatureDeclarations(
      path,
      readFileSync(resolve(repo, path), "utf8"),
    ).get(binding.name);
    const inventory = feature && featureInventory[feature.id];
    if (
      !inventory ||
      inventory.file !== path ||
      features.some((row) => row.id === feature.id)
    )
      throw new Error(`Uninventoried/duplicate feature: ${name}`);
    if (
      !feature.preparation?.owner ||
      !feature.preparation?.detail ||
      !["coordinated", "delegated", "on-demand"].includes(
        feature.preparation.mode,
      )
    )
      throw new Error(`Missing preparation: ${name}`);
    const ids = new Set();
    if (!feature.resources?.length)
      throw new Error(`Missing resources: ${name}`);
    for (const resource of feature.resources) {
      if (
        !resource.id ||
        ids.has(resource.id) ||
        !resource.owner ||
        ![
          "versioned-content",
          "synced-records",
          "temporary",
          "online-only",
        ].includes(resource.policy) ||
        !Number.isSafeInteger(resource.representation) ||
        resource.representation < 1 ||
        !resource.platforms?.length ||
        resource.platforms.some(
          (platform) => !["mobile", "desktop", "browser"].includes(platform),
        ) ||
        (resource.policy === "online-only" && !resource.reason)
      )
        throw new Error(`Incomplete resource: ${name}`);
      ids.add(resource.id);
    }
    for (const command of feature.commands ?? [])
      if (
        !command.id ||
        !command.owner ||
        !["local", "delegated", "online"].includes(command.mode) ||
        (command.mode === "online" && !command.reason)
      )
        throw new Error(`Incomplete command: ${name}`);
    for (const test of inventory.tests)
      if (!existsSync(resolve(repo, test)))
        throw new Error(`Missing regression source: ${test}`);
    features.push({
      ...feature,
      source: path,
      testSources: inventory.tests,
      limitation: inventory.limitation,
      registration: "source",
      qualification: "not-run",
    });
  }
  if (features.length !== Object.keys(featureInventory).length)
    throw new Error("Registry/inventory mismatch");
  return {
    features,
    platforms: ["mobile", "desktop", "browser"],
    qualification: "not-run",
    shellGuarantee: "No new browser or native PDF WebView shell guarantee",
    legacyExceptions,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => !["--coverage", "--check"].includes(arg)))
      throw new Error(
        "Usage: local-data-boundaries.mjs [--coverage] [--check]",
      );
    if (args.includes("--coverage")) {
      const report = collectCoverage();
      console.log(
        args.includes("--check")
          ? `${report.features.length} features registered; runtime qualification NOT RUN`
          : JSON.stringify(report, null, 2),
      );
    } else {
      const result = auditBoundaries();
      for (const failure of result.failures)
        console.error(`${failure.file}:${failure.line}: ${failure.message}`);
      console.log(
        `Inspected ${result.visited.length} consumer/helper files; ${result.delegated.length} finite delegated seams; ${legacyExceptions.length} explicit legacy route exceptions. Runtime qualification NOT RUN.`,
      );
      process.exitCode = result.failures.length ? 1 : 0;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
