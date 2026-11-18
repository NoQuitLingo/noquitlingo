import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as prettier from "prettier";
import ts from "typescript";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const currentActivityRoot = path.join(
  repoRoot,
  "packages/shared/src/currentActivity",
);
const domainRoot = path.join(currentActivityRoot, "domains");
const registryPath = path.join(domainRoot, "registry.ts");
const routeRegistryPath = path.join(
  repoRoot,
  "apps/web/src/currentActivity/productActivityRoutes.json",
);
const appPath = path.join(repoRoot, "apps/web/src/App.tsx");
const journeyCatalogPath = path.join(
  repoRoot,
  "apps/desktop/scripts/activity-journey-catalog.mjs",
);
const reportPath = path.join(
  repoRoot,
  "docs/local/desktop-context-hub-v1/context-coverage.md",
);
const checkOnly = process.argv.includes("--check");

const FACT_PROJECTIONS = new Set([
  "recent_action",
  "pattern_input",
  "recent_action_and_pattern",
  "diagnostic",
  "none",
]);
const ANALYTICS_DISPOSITIONS = new Set([
  "emit",
  "none",
  "evidence_owned",
  "specialized_pipeline",
]);
const PRIVACY_CLASSES = new Set([
  "content_free",
  "local_content",
  "identifier_only",
]);
const CAPABILITY_PROJECTIONS = new Set([
  "ongoing",
  "recent_action",
  "ongoing_and_recent",
  "pattern_input",
  "diagnostic",
  "none",
]);
const CAPABILITY_COVERAGE = new Set(["journey", "contract", "none"]);
const ACTIVITY_PLATFORMS = new Set(["web", "mobile", "desktop"]);
const NON_ACTION_ROUTE_ACTIVITY_NAMES = new Set([
  "account",
  "nav",
  "library",
  "voice",
  "pdf",
  "sentence_study",
  "insights",
  "review",
  "settings",
  "podcast",
  "audiobook",
  "comic",
  "media",
]);
const IGNORED_APP_ROUTES = new Map([
  ["/", "redirect"],
  ["*", "fallback redirect"],
  ["/performance/time", "legacy redirect"],
  ["/review-queue", "legacy redirect"],
  ["/profile-stats", "legacy redirect"],
  ["/aui-stream-demo", "feature-gated developer surface"],
  ["/debug", "developer surface"],
  ["/debug/analytics-tracker", "developer surface"],
  ["/debug/voxtral-realtime", "developer surface"],
  ["/debug/voice-lab", "developer surface"],
  ["/debug/practice", "developer surface"],
]);

const toRepoPath = (filePath) =>
  path.relative(repoRoot, filePath).split(path.sep).join("/");

function listFiles(directory, { tests = false } = {}) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "out" ||
      entry.name === "dist" ||
      entry.name === "coverage"
    ) {
      continue;
    }
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(absolutePath, { tests }));
      continue;
    }
    if (!/\.(?:ts|tsx|js|jsx|mjs)$/.test(entry.name)) continue;
    const isTest = /\.(?:test|spec)\.[^.]+$/.test(entry.name);
    if (tests !== isTest) continue;
    files.push({
      path: toRepoPath(absolutePath),
      absolutePath,
      text: fs.readFileSync(absolutePath, "utf8"),
    });
  }
  return files;
}

function unwrapExpression(expression) {
  let current = expression;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function propertyName(node) {
  if (!node?.name) return undefined;
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) {
    return node.name.text;
  }
  return undefined;
}

function objectProperty(object, name) {
  return object.properties.find(
    (property) =>
      ts.isPropertyAssignment(property) && propertyName(property) === name,
  );
}

function stringProperty(object, name) {
  const property = objectProperty(object, name);
  if (!property) return undefined;
  const value = unwrapExpression(property.initializer);
  return ts.isStringLiteralLike(value) ? value.text : undefined;
}

function stringArrayProperty(object, name) {
  const property = objectProperty(object, name);
  if (!property) return [];
  const value = unwrapExpression(property.initializer);
  if (!ts.isArrayLiteralExpression(value)) return [];
  return value.elements
    .map((element) => unwrapExpression(element))
    .filter((element) => ts.isStringLiteralLike(element))
    .map((element) => element.text);
}

function exported(statement) {
  return Boolean(
    statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    ),
  );
}

function parseRegistryDefinitionNames(absolutePath) {
  const source = ts.createSourceFile(
    absolutePath,
    fs.readFileSync(absolutePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        !ts.isIdentifier(declaration.name) ||
        declaration.name.text !== "activityDomainDefinitions" ||
        !declaration.initializer
      ) {
        continue;
      }
      const initializer = unwrapExpression(declaration.initializer);
      if (!ts.isArrayLiteralExpression(initializer)) return new Set();
      return new Set(
        initializer.elements
          .map((element) => unwrapExpression(element))
          .filter((element) => ts.isIdentifier(element))
          .map((element) => element.text),
      );
    }
  }
  return new Set();
}

function parseDomainModule(absolutePath) {
  const text = fs.readFileSync(absolutePath, "utf8");
  const source = ts.createSourceFile(
    absolutePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let definition;
  const capabilitySymbols = [];

  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) {
          continue;
        }
        const name = declaration.name.text;
        const initializer = unwrapExpression(declaration.initializer);
        if (
          ts.isCallExpression(initializer) &&
          ts.isIdentifier(initializer.expression) &&
          initializer.expression.text === "defineActivityDomain"
        ) {
          const argument = unwrapExpression(initializer.arguments[0]);
          if (!argument || !ts.isObjectLiteralExpression(argument)) continue;
          const domain = stringProperty(argument, "domain");
          const factsProperty = objectProperty(argument, "facts");
          const factsObject = factsProperty
            ? unwrapExpression(factsProperty.initializer)
            : undefined;
          const facts = [];
          if (factsObject && ts.isObjectLiteralExpression(factsObject)) {
            for (const factProperty of factsObject.properties) {
              if (!ts.isPropertyAssignment(factProperty)) continue;
              const factKey = propertyName(factProperty);
              const factObject = unwrapExpression(factProperty.initializer);
              if (!factKey || !ts.isObjectLiteralExpression(factObject)) {
                continue;
              }
              facts.push({
                factKey,
                type: stringProperty(factObject, "type"),
                projection: stringProperty(factObject, "projection"),
                analytics: stringProperty(factObject, "analytics"),
                privacy: stringProperty(factObject, "privacy"),
                test: stringProperty(factObject, "test"),
              });
            }
          }
          const capabilitiesProperty = objectProperty(argument, "capabilities");
          const capabilitiesObject = capabilitiesProperty
            ? unwrapExpression(capabilitiesProperty.initializer)
            : undefined;
          const capabilities = [];
          if (
            capabilitiesObject &&
            ts.isObjectLiteralExpression(capabilitiesObject)
          ) {
            for (const capabilityProperty of capabilitiesObject.properties) {
              if (!ts.isPropertyAssignment(capabilityProperty)) continue;
              const capabilityKey = propertyName(capabilityProperty);
              const capabilityObject = unwrapExpression(
                capabilityProperty.initializer,
              );
              if (
                !capabilityKey ||
                !ts.isObjectLiteralExpression(capabilityObject)
              ) {
                continue;
              }
              capabilities.push({
                capabilityKey,
                id: `${domain}.${capabilityKey}`,
                projection: stringProperty(capabilityObject, "projection"),
                authority: stringProperty(capabilityObject, "authority"),
                platforms: stringArrayProperty(capabilityObject, "platforms"),
                factKeys: stringArrayProperty(capabilityObject, "factKeys"),
                coverage: stringProperty(capabilityObject, "coverage"),
                test: stringProperty(capabilityObject, "test"),
                reason: stringProperty(capabilityObject, "reason"),
              });
            }
          }
          definition = { name, domain, facts, capabilities };
          continue;
        }
        if (exported(statement) && ts.isObjectLiteralExpression(initializer)) {
          capabilitySymbols.push(name);
        }
      }
    }
    if (
      ts.isFunctionDeclaration(statement) &&
      exported(statement) &&
      statement.name?.text.endsWith("Activity")
    ) {
      capabilitySymbols.push(statement.name.text);
    }
  }

  return {
    path: toRepoPath(absolutePath),
    text,
    definition,
    capabilitySymbols: [...new Set(capabilitySymbols)],
  };
}

function referencesAny(file, symbols) {
  return symbols.some((symbol) =>
    new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(
      file.text,
    ),
  );
}

function camelToSnake(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/-/g, "_")
    .toLowerCase();
}

const registeredDefinitionNames = parseRegistryDefinitionNames(registryPath);
const domainModules = fs
  .readdirSync(domainRoot, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
  .map((entry) => parseDomainModule(path.join(domainRoot, entry.name)))
  .filter((module) => module.definition);
const facts = domainModules.flatMap((module) =>
  module.definition.facts.map((fact) => ({
    ...fact,
    domain: module.definition.domain,
    definitionName: module.definition.name,
    modulePath: module.path,
  })),
);
const capabilities = domainModules.flatMap((module) =>
  module.definition.capabilities.map((capability) => ({
    ...capability,
    domain: module.definition.domain,
    definitionName: module.definition.name,
    modulePath: module.path,
  })),
);
const journeyCatalogModule = await import(
  pathToFileURL(journeyCatalogPath).href
);
const journeyCatalog = journeyCatalogModule.loadActivityJourneyCatalog();
const journeyCapabilityIds = new Set(
  journeyCatalog.scenarios.flatMap((scenario) => scenario.capabilityIds ?? []),
);

const webRuntimeFiles = listFiles(path.join(repoRoot, "apps/web/src"));
const mobileRuntimeFiles = listFiles(path.join(repoRoot, "apps/mobile"));
const webTestFiles = [
  ...listFiles(path.join(repoRoot, "apps/web/src"), { tests: true }),
  ...listFiles(path.join(repoRoot, "apps/web/e2e"), { tests: true }),
];
const mobileTestFiles = listFiles(path.join(repoRoot, "apps/mobile"), {
  tests: true,
});
const sharedTestFiles = listFiles(currentActivityRoot, { tests: true });

const domainAudits = domainModules.map((module) => {
  const definition = module.definition;
  const factKeys = definition.facts.map((fact) => fact.factKey);
  const capabilityIds = definition.capabilities.map(
    (capability) => capability.id,
  );
  const factTypes = definition.facts.map((fact) => fact.type).filter(Boolean);
  const testTokens = [
    ...factTypes,
    ...factKeys,
    ...factKeys.map(camelToSnake),
    ...capabilityIds,
    ...module.capabilitySymbols,
  ];
  const testEvidence = (files) =>
    files.filter((file) =>
      testTokens.some((token) => file.text.includes(token)),
    );
  return {
    ...module,
    domain: definition.domain,
    facts: definition.facts,
    capabilities: definition.capabilities,
    registered: registeredDefinitionNames.has(definition.name),
    webRuntime: webRuntimeFiles.filter((file) =>
      referencesAny(file, module.capabilitySymbols),
    ),
    mobileRuntime: mobileRuntimeFiles.filter((file) =>
      referencesAny(file, module.capabilitySymbols),
    ),
    webTests: testEvidence(webTestFiles),
    mobileTests: testEvidence(mobileTestFiles),
    sharedTests: testEvidence(sharedTestFiles),
  };
});

const routeRegistry = JSON.parse(fs.readFileSync(routeRegistryPath, "utf8"));
const routes = routeRegistry.routes || [];
const appText = fs.readFileSync(appPath, "utf8");
const productAppRoutes = [
  ...new Set(
    Array.from(appText.matchAll(/\bpath="([^"]+)"/g), (match) => match[1]),
  ),
].filter((route) => !IGNORED_APP_ROUTES.has(route));
const routeAudits = routes.map((route) => {
  const detailFiles = route.detailSourceId
    ? webRuntimeFiles.filter((file) => file.text.includes(route.detailSourceId))
    : [];
  return {
    route,
    detailFiles,
    detailImplemented: !route.detailSourceId || detailFiles.length > 0,
  };
});

const hardGaps = [];
const warnings = [];
const factTypes = facts.map((fact) => fact.type).filter(Boolean);
const duplicateFactTypes = factTypes.filter(
  (type, index) => factTypes.indexOf(type) !== index,
);
for (const type of [...new Set(duplicateFactTypes)]) {
  hardGaps.push(`Activity Fact type 重复定义：${type}。`);
}

const capabilityIds = capabilities.map((capability) => capability.id);
for (const id of capabilityIds.filter(
  (value, index) => capabilityIds.indexOf(value) !== index,
)) {
  hardGaps.push(`Semantic Capability ID 重复定义：${id}。`);
}
const capabilityIdSet = new Set(capabilityIds);
for (const id of journeyCapabilityIds) {
  if (!capabilityIdSet.has(id)) {
    hardGaps.push(`Journey 引用了未定义的 Semantic Capability：${id}。`);
  }
}
const allActivityTestFiles = [
  ...sharedTestFiles,
  ...webTestFiles,
  ...mobileTestFiles,
];

for (const audit of domainAudits) {
  if (!audit.domain) {
    hardGaps.push(`${audit.path} 缺少 domain。`);
  }
  if (!audit.registered) {
    hardGaps.push(
      `${audit.definition.name} 未登记到 activityDomainDefinitions。`,
    );
  }
  if (audit.capabilitySymbols.length === 0) {
    hardGaps.push(`${audit.path} 没有 exported Domain Capability。`);
  }
  if (audit.capabilities.length === 0) {
    hardGaps.push(`${audit.path} 没有 Semantic Capability 分类。`);
  }
  if (audit.webRuntime.length === 0) {
    hardGaps.push(
      `${audit.domain} Domain Capability 没有 Web runtime 使用点。`,
    );
  }
  if (audit.mobileRuntime.length === 0) {
    hardGaps.push(
      `${audit.domain} Domain Capability 没有 Mobile runtime 使用点。`,
    );
  }
  if (audit.webTests.length === 0) {
    warnings.push(`${audit.domain} 没有直接匹配到 Web behavioral test token。`);
  }
  if (audit.mobileTests.length === 0) {
    warnings.push(
      `${audit.domain} 没有直接匹配到 Mobile behavioral test token。`,
    );
  }
  for (const fact of audit.facts) {
    const label = `${audit.domain}.${fact.factKey}`;
    if (!fact.type || !/^.+\..+\.v\d+$/.test(fact.type)) {
      hardGaps.push(`${label} 缺少版本化 Fact type。`);
    }
    if (!FACT_PROJECTIONS.has(fact.projection)) {
      hardGaps.push(`${label} 缺少合法 Fact projection。`);
    }
    if (!ANALYTICS_DISPOSITIONS.has(fact.analytics)) {
      hardGaps.push(`${label} 缺少合法 Analytics disposition。`);
    }
    if (!PRIVACY_CLASSES.has(fact.privacy)) {
      hardGaps.push(`${label} 缺少合法 privacy classification。`);
    }
    if (!fact.test?.trim()) {
      hardGaps.push(`${label} 缺少验证 fixture 描述。`);
    }
    const factKeyOccurrences = Array.from(
      audit.text.matchAll(new RegExp(`\\b${fact.factKey}\\b`, "g")),
    ).length;
    if (factKeyOccurrences < 2) {
      hardGaps.push(`${label} 已定义但没有 projector/capability 分支。`);
    }
  }
  const knownFactKeys = new Set(audit.facts.map((fact) => fact.factKey));
  const classifiedFactKeys = new Set();
  for (const capability of audit.capabilities) {
    const label = capability.id;
    if (!CAPABILITY_PROJECTIONS.has(capability.projection)) {
      hardGaps.push(`${label} 缺少合法 Capability projection。`);
    }
    if (!capability.authority?.trim()) {
      hardGaps.push(`${label} 缺少权威 acceptance boundary。`);
    }
    if (
      capability.platforms.length === 0 ||
      capability.platforms.some((platform) => !ACTIVITY_PLATFORMS.has(platform))
    ) {
      hardGaps.push(`${label} 缺少合法 platform 分类。`);
    }
    if (!CAPABILITY_COVERAGE.has(capability.coverage)) {
      hardGaps.push(`${label} 缺少合法 coverage 分类。`);
    }
    if (!capability.test?.trim()) {
      hardGaps.push(`${label} 缺少验证合同。`);
    }
    if (capability.projection === "none") {
      if (capability.coverage !== "none" || !capability.reason?.trim()) {
        hardGaps.push(
          `${label} 的 none 分类必须同时声明 reason 和 coverage=none。`,
        );
      }
    } else if (capability.coverage === "none") {
      hardGaps.push(`${label} 有 Activity projection 却没有验证 coverage。`);
    }
    for (const factKey of capability.factKeys) {
      if (!knownFactKeys.has(factKey)) {
        hardGaps.push(`${label} 引用了未知 Fact key：${factKey}。`);
      }
      classifiedFactKeys.add(factKey);
    }
    const capabilityFactTypes = capability.factKeys
      .map(
        (factKey) => audit.facts.find((fact) => fact.factKey === factKey)?.type,
      )
      .filter(Boolean);
    if (capability.coverage === "journey") {
      const evidenceScenarios = journeyCatalog.scenarios.filter((scenario) =>
        (scenario.capabilityIds ?? []).includes(capability.id),
      );
      if (evidenceScenarios.length === 0) {
        hardGaps.push(
          `${label} 缺少 deterministic Journey capability evidence。`,
        );
      } else {
        const plannedFactTypes = new Set(
          evidenceScenarios.flatMap(
            (scenario) => scenario.expectedContext?.factTypes ?? [],
          ),
        );
        for (const factType of capabilityFactTypes) {
          if (!plannedFactTypes.has(factType)) {
            hardGaps.push(
              `${label} 的 Journey 未声明 Fact evidence：${factType}。`,
            );
          }
        }
      }
    }
    if (capability.coverage === "contract") {
      const evidenceFiles = allActivityTestFiles.filter((file) =>
        file.text.includes(capability.id),
      );
      if (evidenceFiles.length === 0) {
        hardGaps.push(`${label} 缺少命名 contract test evidence。`);
      } else {
        const evidenceText = evidenceFiles.map((file) => file.text).join("\n");
        for (const factType of capabilityFactTypes) {
          if (!evidenceText.includes(factType)) {
            hardGaps.push(
              `${label} 的 contract test 未断言 Fact：${factType}。`,
            );
          }
        }
      }
    }
  }
  for (const factKey of knownFactKeys) {
    if (!classifiedFactKeys.has(factKey)) {
      hardGaps.push(
        `${audit.domain}.${factKey} 没有关联 Semantic Capability。`,
      );
    }
  }
  if (
    audit.facts.length > 0 &&
    !audit.text.includes("publishDomainActivityFact")
  ) {
    hardGaps.push(`${audit.domain} Domain 没有通过共享 Fact publisher。`);
  }
}

const routePaths = routes.map((route) => route.path);
const routeIds = routes.map((route) => route.id);
for (const appRoute of productAppRoutes) {
  if (!routePaths.includes(appRoute)) {
    hardGaps.push(`产品路由 ${appRoute} 没有 Activity route registry 项。`);
  }
}
for (const routePath of routePaths.filter(
  (value, index) => routePaths.indexOf(value) !== index,
)) {
  hardGaps.push(`Activity route registry 重复声明 ${routePath}。`);
}
for (const id of routeIds.filter(
  (value, index) => routeIds.indexOf(value) !== index,
)) {
  hardGaps.push(`Activity route registry 重复声明 ID ${id}。`);
}
if (routeRegistry.schemaVersion !== 1) {
  hardGaps.push(
    `Activity route registry schemaVersion 必须为 1，当前为 ${routeRegistry.schemaVersion ?? "未声明"}。`,
  );
}
for (const audit of routeAudits) {
  const route = audit.route;
  for (const field of [
    "id",
    "path",
    "domain",
    "activity",
    "journey",
    "title",
    "priority",
  ]) {
    if (route[field] === undefined || route[field] === "") {
      hardGaps.push(`${route.path || route.id || "<route>"} 缺少 ${field}。`);
    }
  }
  if (NON_ACTION_ROUTE_ACTIVITY_NAMES.has(route.activity)) {
    hardGaps.push(
      `${route.path} 的 activity=${route.activity} 只是领域名，不能回答用户正在做什么。`,
    );
  }
  if (!audit.detailImplemented) {
    hardGaps.push(
      `${route.path} 缺少声明的 Activity detail Source ${route.detailSourceId}。`,
    );
  }
}

const prohibitedCodePaths = [
  "packages/shared/src/learningContext",
  "apps/web/src/learningContext",
  "apps/mobile/src/learningContext",
];
for (const relativePath of prohibitedCodePaths) {
  if (fs.existsSync(path.join(repoRoot, relativePath))) {
    hardGaps.push(`旧 Context 路径仍存在：${relativePath}。`);
  }
}
for (const relativePath of [
  "apps/web/src/learningContext/contextInteractionCatalog.json",
  "apps/web/src/learningContext/contextCoverageCatalog.json",
]) {
  if (fs.existsSync(path.join(repoRoot, relativePath))) {
    hardGaps.push(`手工旧目录仍存在：${relativePath}。`);
  }
}

const productionFiles = [
  ...listFiles(path.join(repoRoot, "packages/shared/src")),
  ...webRuntimeFiles,
  ...mobileRuntimeFiles,
  ...listFiles(path.join(repoRoot, "apps/desktop/src")),
];
const legacyTokenPattern =
  /@lumoralingo\/shared\/learning-context|(?:^|[./])learningContext(?:[/'"]|$)|emitLearningContextEvent|useFocusedLearningContextSource|ContextEventV1|DerivedBehaviorSignalV1|ActivityBehaviorV1|recentBehaviors|recent_behavior(?:_and_pattern)?/;
for (const file of productionFiles) {
  if (legacyTokenPattern.test(file.text)) {
    hardGaps.push(`Production code 仍引用旧 Context contract：${file.path}。`);
  }
  if (
    file.text.includes("publishDomainActivityFact") &&
    !file.path.startsWith("packages/shared/src/currentActivity/domains/")
  ) {
    hardGaps.push(`Domain Fact publisher 越界使用：${file.path}。`);
  }
}

const packageJson = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "packages/shared/package.json"), "utf8"),
);
if (packageJson.exports?.["./learning-context"]) {
  hardGaps.push(
    "@lumoralingo/shared 仍暴露 ./learning-context compatibility path。",
  );
}
const sharedRootIndex = fs.readFileSync(
  path.join(repoRoot, "packages/shared/src/index.ts"),
  "utf8",
);
if (
  sharedRootIndex.includes("learningContext") ||
  sharedRootIndex.includes("currentActivity")
) {
  hardGaps.push(
    "Shared root 不得暴露 legacy 或 Current Activity；必须使用 ./current-activity subpath。",
  );
}

const representativeEvidence = [
  {
    path: "apps/web/e2e/current-activity.spec.ts",
    tokens: ["__LL_CURRENT_ACTIVITY__", ".recent.find"],
  },
  {
    path: "apps/mobile/src/currentActivity/MobilePodcastActivityBridge.test.tsx",
    tokens: [".recent.find", "podcast.playback_started.v1"],
  },
  {
    path: "apps/desktop/scripts/context-inspector.e2e.mjs",
    tokens: ["context.ongoing.primary", "context.recent", "recentFacts"],
  },
  {
    path: "packages/shared/src/currentActivity/__tests__/domains.test.ts",
    tokens: ["getActivityFactDefinitions", "exhaustively classifies"],
  },
];
for (const evidence of representativeEvidence) {
  const absolutePath = path.join(repoRoot, evidence.path);
  if (!fs.existsSync(absolutePath)) {
    hardGaps.push(`代表性 Activity 证据不存在：${evidence.path}。`);
    continue;
  }
  const text = fs.readFileSync(absolutePath, "utf8");
  const missing = evidence.tokens.filter((token) => !text.includes(token));
  if (missing.length > 0) {
    hardGaps.push(
      `代表性 Activity 证据 ${evidence.path} 缺少：${missing.join("、")}。`,
    );
  }
}

const escapeCell = (value) => String(value).replaceAll("|", "\\|");
const evidenceCell = (files) =>
  files.length > 0
    ? files
        .slice(0, 4)
        .map((file) => `\`${file.path}\``)
        .join("<br>")
    : "❌ none";
const reportLines = [
  "# Current Activity Context 覆盖报告",
  "",
  "> 本文由 `pnpm context:coverage` 从运行中的 `activityDomainDefinitions`、Domain Capability 源码、Web/Mobile runtime 使用点、Activity route registry 与代表性自动化证据生成。它是本地审计快照，不提交 Git；不存在独立手工 interaction catalog。",
  "",
  "## 结论",
  "",
  `- Domain definitions：${domainAudits.length}`,
  `- Classified Semantic Capabilities：${capabilities.length}`,
  `- Classified Activity Facts：${facts.length}`,
  `- Web/Mobile runtime parity：${domainAudits.filter((audit) => audit.webRuntime.length > 0 && audit.mobileRuntime.length > 0).length}/${domainAudits.length}`,
  `- Product routes registered：${productAppRoutes.filter((route) => routePaths.includes(route)).length}/${productAppRoutes.length}`,
  `- Detail Sources implemented：${routeAudits.filter((audit) => audit.route.detailSourceId && audit.detailImplemented).length}/${routeAudits.filter((audit) => audit.route.detailSourceId).length}`,
  `- Blockers：${hardGaps.length}`,
  `- Warnings：${warnings.length}`,
  "",
  "```mermaid",
  "flowchart LR",
  "  Capability[Domain Capability] --> Fact[Confirmed Activity Fact]",
  "  State[Authoritative Domain State] --> Projection[Domain Contribution]",
  "  Fact --> Projection",
  "  Projection --> Runtime[Current Activity Runtime]",
  "  Runtime --> Context[CurrentActivityContextV1]",
  "  Context --> Inspector[Inspector / Consumer]",
  "```",
  "",
  "## Domain Capability 与 Fact 分类",
  "",
  "| Domain | Capabilities | Facts | Capability symbols | Web runtime | Mobile runtime | Tests |",
  "| --- | ---: | ---: | --- | --- | --- | --- |",
  ...domainAudits.map(
    (audit) =>
      `| ${escapeCell(audit.domain)} | ${audit.capabilities.length} | ${audit.facts.length} | ${escapeCell(audit.capabilitySymbols.map((value) => `\`${value}\``).join("、"))} | ${escapeCell(evidenceCell(audit.webRuntime))} | ${escapeCell(evidenceCell(audit.mobileRuntime))} | ${escapeCell(evidenceCell([...audit.sharedTests, ...audit.webTests, ...audit.mobileTests]))} |`,
  ),
  "",
  "| Semantic Capability | Projection | Authority | Platforms | Coverage | Verification contract |",
  "| --- | --- | --- | --- | --- | --- |",
  ...capabilities.map(
    (capability) =>
      `| \`${escapeCell(capability.id)}\` | \`${escapeCell(capability.projection)}\` | ${escapeCell(capability.authority)} | ${escapeCell(capability.platforms.join(", "))} | \`${escapeCell(capability.coverage)}\` | ${escapeCell(capability.test)}${capability.reason ? `<br>None reason: ${escapeCell(capability.reason)}` : ""} |`,
  ),
  "",
  "| Fact type | Projection | Analytics | Privacy | Fixture contract |",
  "| --- | --- | --- | --- | --- |",
  ...facts.map(
    (fact) =>
      `| \`${escapeCell(fact.type)}\` | \`${escapeCell(fact.projection)}\` | \`${escapeCell(fact.analytics)}\` | \`${escapeCell(fact.privacy)}\` | ${escapeCell(fact.test)} |`,
  ),
  "",
  "## Product route registry",
  "",
  "| Journey | Route | Domain / Activity | Detail Source |",
  "| --- | --- | --- | --- |",
  ...routeAudits.map(
    ({ route, detailImplemented }) =>
      `| ${escapeCell(route.journey)} | \`${escapeCell(route.path)}\` | ${escapeCell(route.domain)} / ${escapeCell(route.activity)} | ${route.detailSourceId ? `${detailImplemented ? "✅" : "❌"} \`${escapeCell(route.detailSourceId)}\`` : "journey contribution"} |`,
  ),
  "",
  "## Enforcement",
  "",
  "- Consumer 只读取 `CurrentActivityContextV1` 的 `ongoing + recent`; bounded Fact/pattern 仅作为 runtime 内部证据和 advanced diagnostics。",
  "- 每个 Semantic Capability 必须声明 authority、projection、platform、coverage 与验证合同；`none` 必须说明原因。",
  "- 每个 Fact 必须声明 Projection、Analytics、Privacy 与验证 fixture 分类，并关联到 Semantic Capability。",
  "- `journey` Capability 必须由 Journey Catalog 按 ID 覆盖；`contract` Capability 必须有命名测试。",
  "- 每个 Domain Capability 必须有 Web 与 Mobile 的真实 runtime 使用点。",
  "- Product route activity 必须是可回答‘正在做什么’的动作，不能只重复领域名。",
  "- Shared root 不暴露 Current Activity；调用方必须使用 `@lumoralingo/shared/current-activity`。",
  "- 旧 Learning Context 路径、Event/Signal Consumer、compatibility export 与手工 interaction catalog 会阻断 Gate。",
  "- `publishDomainActivityFact` 只能位于领域能力模块内。",
  "",
  "## Blockers",
  "",
  ...(hardGaps.length > 0
    ? hardGaps.map((gap) => `- ❌ ${gap}`)
    : ["- ✅ 没有阻断项。"]),
  "",
  "## Warnings",
  "",
  ...(warnings.length > 0
    ? warnings.map((warning) => `- ⚠️ ${warning}`)
    : ["- ✅ 没有警告。"]),
  "",
  "## 自动检查",
  "",
  "```bash",
  "pnpm context:coverage",
  "pnpm context:coverage:check",
  "pnpm --filter @lumoralingo/shared test -- currentActivity",
  "pnpm --filter @lumoralingo/desktop test:context-contract-harness",
  "pnpm --filter @lumoralingo/desktop test:e2e:context-inspector",
  "```",
  "",
];

const prettierConfig = (await prettier.resolveConfig(reportPath)) ?? {};
const report = await prettier.format(`${reportLines.join("\n")}\n`, {
  ...prettierConfig,
  filepath: reportPath,
});
if (!checkOnly) {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, report, "utf8");
}

if (checkOnly && hardGaps.length > 0) {
  console.error(hardGaps.map((gap) => `- ${gap}`).join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Current Activity coverage: ${domainAudits.length} domains, ${capabilities.length} classified capabilities, ${facts.length} classified facts, ${domainAudits.filter((audit) => audit.webRuntime.length > 0 && audit.mobileRuntime.length > 0).length}/${domainAudits.length} Web/Mobile runtime parity, ${routeAudits.length} routes, ${hardGaps.length} blockers, ${warnings.length} warnings.`,
  );
}
