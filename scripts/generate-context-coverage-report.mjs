import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as prettier from "prettier";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const catalogPath = path.join(
  repoRoot,
  "apps/web/src/learningContext/contextCoverageCatalog.json",
);
const appPath = path.join(repoRoot, "apps/web/src/App.tsx");
const reportPath = path.join(
  repoRoot,
  "docs/local/desktop-context-hub-v1/context-coverage.md",
);
const checkOnly = process.argv.includes("--check");

const toRepoPath = (filePath) =>
  path.relative(repoRoot, filePath).split(path.sep).join("/");

function listRuntimeFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "stories") continue;
      files.push(...listRuntimeFiles(absolutePath));
      continue;
    }
    if (!/\.(?:ts|tsx|js|jsx|mjs)$/.test(entry.name)) continue;
    if (/\.(?:test|spec|stories)\./.test(entry.name)) continue;
    files.push({
      path: toRepoPath(absolutePath),
      text: fs.readFileSync(absolutePath, "utf8"),
    });
  }
  return files;
}

const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const webRuntimeFiles = listRuntimeFiles(path.join(repoRoot, "apps/web/src"));
const sharedContextFiles = listRuntimeFiles(
  path.join(repoRoot, "packages/shared/src/learningContext"),
);
const sharedContextText = sharedContextFiles
  .map((file) => file.text)
  .join("\n");

const eventMethodByType = {
  "reading.lookup.v1": "lookup",
  "sentence_study.lookup.v1": "lookup",
  "sentence_study.response.v1": "response",
  "review.lookup.v1": "lookup",
  "review.answer_submitted.v1": "answerSubmitted",
  "pdf.lookup.v1": "lookup",
  "comic.lookup.v1": "lookup",
  "voice.practice_response.v1": "response",
  "media.lookup.v1": "lookup",
  "media.bookmark_sentence.v1": "bookmarkSentence",
  "media.unclear_mark.v1": "markUnclear",
  "media.segment_replayed.v1": "segmentReplayed",
  "media.playback_rewound.v1": "playbackRewound",
  "library.item_opened.v1": "itemOpened",
};

const ignoredAppRoutes = new Map([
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

const appText = fs.readFileSync(appPath, "utf8");
const appRoutes = Array.from(
  appText.matchAll(/\bpath="([^"]+)"/g),
  (match) => match[1],
);
const productAppRoutes = [...new Set(appRoutes)].filter(
  (route) => !ignoredAppRoutes.has(route),
);
const catalogPaths = catalog.routes.map((route) => route.path);
const catalogPathSet = new Set(catalogPaths);
const missingCatalogRoutes = productAppRoutes.filter(
  (route) => !catalogPathSet.has(route),
);
const duplicateCatalogPaths = catalogPaths.filter(
  (route, index) => catalogPaths.indexOf(route) !== index,
);
const catalogIds = catalog.routes.map((route) => route.id);
const duplicateCatalogIds = catalogIds.filter(
  (id, index) => catalogIds.indexOf(id) !== index,
);

function inspectEvidence(contract, sourceToken) {
  const requiredTokens = [
    sourceToken,
    ...(contract.requiredFields || []),
    ...(contract.events || []),
  ].filter(Boolean);
  const items = (contract.testEvidence || []).map((relativePath) => {
    const absolutePath = path.join(repoRoot, relativePath);
    if (!fs.existsSync(absolutePath)) {
      return { path: relativePath, exists: false, matchedTokens: [] };
    }
    const text = fs.readFileSync(absolutePath, "utf8");
    return {
      path: relativePath,
      exists: true,
      matchedTokens: requiredTokens.filter((token) => text.includes(token)),
    };
  });
  const matchedTokens = new Set(items.flatMap((item) => item.matchedTokens));
  return {
    items,
    requiredTokens,
    missingTokens: requiredTokens.filter((token) => !matchedTokens.has(token)),
    verified:
      items.length > 0 &&
      items.every((item) => item.exists) &&
      requiredTokens.every((token) => matchedTokens.has(token)),
  };
}

function inspectRequiredFields(contract, implementationFiles) {
  const runtimeText = implementationFiles.map((file) => file.text).join("\n");
  return (contract.requiredFields || []).map((field) => ({
    field,
    implemented: runtimeText.includes(field),
  }));
}

const routeAudits = catalog.routes.map((route) => {
  const detailFiles = route.detailSourceId
    ? webRuntimeFiles.filter((file) => file.text.includes(route.detailSourceId))
    : [];
  const eventAudits = (route.events || []).map((eventType) => {
    const method = eventMethodByType[eventType];
    const integrationFiles = method
      ? detailFiles.filter(
          (file) =>
            file.text.includes(`.events.${method}(`) &&
            file.text.includes("emitLearningContextEvent"),
        )
      : [];
    return {
      type: eventType,
      method,
      factoryDefined: sharedContextText.includes(`"${eventType}"`),
      integrationFiles,
    };
  });
  const evidence = inspectEvidence(route, route.detailSourceId);
  const requiredFieldAudits = inspectRequiredFields(route, detailFiles);
  const detailImplemented = route.detailSourceId
    ? detailFiles.length > 0
    : true;
  const requiredFieldsImplemented = requiredFieldAudits.every(
    (field) => field.implemented,
  );
  const eventsImplemented = eventAudits.every(
    (event) =>
      Boolean(event.method) &&
      event.factoryDefined &&
      event.integrationFiles.length > 0,
  );
  return {
    route,
    detailFiles,
    detailImplemented,
    eventAudits,
    eventsImplemented,
    requiredFieldAudits,
    requiredFieldsImplemented,
    evidence,
    implementationComplete:
      detailImplemented && requiredFieldsImplemented && eventsImplemented,
    behaviorVerified: route.verification === "behavior" && evidence.verified,
  };
});

const globalSourceAudits = (catalog.globalSources || []).map((source) => {
  const implementationFiles = webRuntimeFiles.filter((file) =>
    file.text.includes(source.ownerId),
  );
  const evidence = inspectEvidence(source, source.ownerId);
  const requiredFieldAudits = inspectRequiredFields(
    source,
    implementationFiles,
  );
  const eventAudits = (source.events || []).map((eventType) => {
    const method = eventMethodByType[eventType];
    const integrationFiles = method
      ? implementationFiles.filter(
          (file) =>
            file.text.includes(`.events.${method}(`) &&
            file.text.includes("emitLearningContextEvent"),
        )
      : [];
    return {
      type: eventType,
      method,
      factoryDefined: sharedContextText.includes(`"${eventType}"`),
      integrationFiles,
    };
  });
  const eventsImplemented = eventAudits.every(
    (event) =>
      Boolean(event.method) &&
      event.factoryDefined &&
      event.integrationFiles.length > 0,
  );
  return {
    source,
    implementationFiles,
    requiredFieldAudits,
    eventAudits,
    evidence,
    implementationComplete:
      implementationFiles.length > 0 &&
      requiredFieldAudits.every((field) => field.implemented) &&
      eventsImplemented,
    behaviorVerified: source.verification === "behavior" && evidence.verified,
  };
});

const hardGaps = [];
for (const route of missingCatalogRoutes) {
  hardGaps.push(`产品路由 ${route} 没有 Context 目录项。`);
}
for (const route of duplicateCatalogPaths) {
  hardGaps.push(`Context 目录重复声明路由 ${route}。`);
}
for (const id of duplicateCatalogIds) {
  hardGaps.push(`Context 目录重复声明 ID ${id}。`);
}
for (const audit of globalSourceAudits) {
  if (!audit.implementationComplete) {
    hardGaps.push(
      `全局旅程 ${audit.source.journey} 缺少 Context Source ${audit.source.ownerId}。`,
    );
  }
  for (const field of audit.requiredFieldAudits) {
    if (!field.implemented) {
      hardGaps.push(
        `全局旅程 ${audit.source.journey} 缺少必需字段 ${field.field}。`,
      );
    }
  }
  for (const event of audit.eventAudits) {
    if (!event.method) {
      hardGaps.push(
        `全局旅程 ${audit.source.journey} 的事件 ${event.type} 没有静态检查映射。`,
      );
    } else if (!event.factoryDefined) {
      hardGaps.push(
        `全局旅程 ${audit.source.journey} 的事件 ${event.type} 缺少共享事件工厂。`,
      );
    } else if (event.integrationFiles.length === 0) {
      hardGaps.push(
        `全局旅程 ${audit.source.journey} 声明了 ${event.type}，但 Source 没有发出该事件。`,
      );
    }
  }
  for (const evidence of audit.evidence.items) {
    if (!evidence.exists) {
      hardGaps.push(
        `全局旅程 ${audit.source.journey} 的自动化证据文件不存在：${evidence.path}。`,
      );
    }
  }
  if (audit.source.verification === "behavior" && !audit.evidence.verified) {
    hardGaps.push(
      `全局旅程 ${audit.source.journey} 缺少完整行为证据：${audit.evidence.missingTokens.join("、") || "未声明测试"}。`,
    );
  }
}
for (const audit of routeAudits) {
  const { route } = audit;
  if (!audit.detailImplemented) {
    hardGaps.push(
      `${route.path} 缺少声明的详细 Context Source ${route.detailSourceId}。`,
    );
  }
  for (const field of audit.requiredFieldAudits) {
    if (!field.implemented) {
      hardGaps.push(`${route.path} 缺少必需 Context 字段 ${field.field}。`);
    }
  }
  for (const event of audit.eventAudits) {
    if (!event.method) {
      hardGaps.push(`${route.path} 的事件 ${event.type} 没有静态检查映射。`);
    } else if (!event.factoryDefined) {
      hardGaps.push(`${route.path} 的事件 ${event.type} 缺少共享事件工厂。`);
    } else if (event.integrationFiles.length === 0) {
      hardGaps.push(
        `${route.path} 声明了 ${event.type}，但对应领域 Source 没有发出该事件。`,
      );
    }
  }
  for (const evidence of audit.evidence.items) {
    if (!evidence.exists) {
      hardGaps.push(`${route.path} 的自动化证据文件不存在：${evidence.path}。`);
    }
  }
  if (route.verification === "behavior" && !audit.evidence.verified) {
    hardGaps.push(
      `${route.path} 缺少完整行为证据：${audit.evidence.missingTokens.join("、") || "未声明测试"}。`,
    );
  }
}

const expectedDetailCount = routeAudits.filter(
  (audit) => audit.route.detailSourceId,
).length;
const implementedGlobalSourceCount = globalSourceAudits.filter(
  (audit) => audit.implementationComplete,
).length;
const implementedDetailCount = routeAudits.filter(
  (audit) => audit.route.detailSourceId && audit.detailImplemented,
).length;
const eventContractCount = routeAudits.reduce(
  (total, audit) => total + audit.eventAudits.length,
  0,
);
const implementedEventContractCount = routeAudits.reduce(
  (total, audit) =>
    total +
    audit.eventAudits.filter(
      (event) =>
        Boolean(event.method) &&
        event.factoryDefined &&
        event.integrationFiles.length > 0,
    ).length,
  0,
);
const behaviorRequiredRouteAudits = routeAudits.filter(
  (audit) => audit.route.verification === "behavior",
);
const behaviorVerifiedRouteCount = behaviorRequiredRouteAudits.filter(
  (audit) => audit.behaviorVerified,
).length;
const behaviorRequiredGlobalAudits = globalSourceAudits.filter(
  (audit) => audit.source.verification === "behavior",
);
const behaviorVerifiedGlobalCount = behaviorRequiredGlobalAudits.filter(
  (audit) => audit.behaviorVerified,
).length;

const escapeCell = (value) => String(value).replaceAll("|", "\\|");
const detailCell = (audit) => {
  if (!audit.route.detailSourceId) return "旅程级";
  return audit.detailImplemented
    ? `✅ ${audit.route.detailSourceId}`
    : `❌ ${audit.route.detailSourceId}`;
};
const eventCell = (audit) => {
  if (audit.eventAudits.length === 0) return "—";
  return audit.eventAudits
    .map((event) => {
      const ok =
        Boolean(event.method) &&
        event.factoryDefined &&
        event.integrationFiles.length > 0;
      return `${ok ? "✅" : "❌"} ${event.type}`;
    })
    .join("<br>");
};
const evidenceCell = (audit) => {
  if (audit.evidence.items.length === 0) return "结构检查";
  const files = audit.evidence.items
    .map((item) => (!item.exists ? `❌ ${item.path}` : `✅ ${item.path}`))
    .join("<br>");
  if (audit.route.verification !== "behavior") {
    return `${files}<br>⚪ 未设为行为门禁`;
  }
  return audit.evidence.verified
    ? `${files}<br>✅ 必需字段/Event 已断言`
    : `${files}<br>❌ 缺少：${audit.evidence.missingTokens.join("、")}`;
};

const reportLines = [
  "# Desktop Context V1 覆盖报告",
  "",
  "> 本文是由 `pnpm context:coverage` 基于路由、Context 目录、运行时代码和行为证据生成的本地审计快照，不提交 Git。结构接入与真实行为验证分开统计；关键旅程缺字段、缺 Event 或缺行为断言都会让 `pnpm context:coverage:check` 失败。",
  "",
  "## 宏观结论",
  "",
  `- 产品路由已登记：${productAppRoutes.length - missingCatalogRoutes.length}/${productAppRoutes.length}`,
  `- Desktop 启动/跨路由全局 Source 已接入：${implementedGlobalSourceCount}/${globalSourceAudits.length}`,
  `- 领域详细 Context Source 已接入：${implementedDetailCount}/${expectedDetailCount}`,
  `- 路由 × 语义事件 Contract 已接入：${implementedEventContractCount}/${eventContractCount}`,
  `- 关键全局旅程行为验证：${behaviorVerifiedGlobalCount}/${behaviorRequiredGlobalAudits.length}`,
  `- 关键页面旅程行为验证：${behaviorVerifiedRouteCount}/${behaviorRequiredRouteAudits.length}`,
  `- 当前实现阻断项：${hardGaps.length}`,
  "",
  "```mermaid",
  "flowchart LR",
  "  Journey[产品旅程目录] --> Domain[领域 Current Context + Events]",
  "  Domain --> Store[Renderer Context Store]",
  "  Store --> Hub[Desktop Context Hub]",
  "  Hub --> Inspector[Context Inspector]",
  "  Hub --> Future[LLM / 语音助手]",
  "```",
  "",
  "旅程级 Context 负责回答“用户在哪个业务场景”；详细领域 Source 负责回答“用户正在看什么、播放什么、选择什么”；Event 负责回答“用户刚刚做了什么”。Context Hub 只做本地聚合和短时间线，不替领域猜业务语义。",
  "",
  "## Desktop 启动与跨路由 Context",
  "",
  "| 旅程 | 领域 | Source | 捕获内容 | 自动化证据 | 结构状态 | 行为状态 |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...globalSourceAudits.map((audit) => {
    const source = audit.source;
    const evidence = audit.evidence.items.length
      ? audit.evidence.items
          .map((item) => (item.exists ? `✅ ${item.path}` : `❌ ${item.path}`))
          .join("<br>")
      : "结构检查";
    const behaviorStatus =
      source.verification !== "behavior"
        ? "⚪ 非关键行为门禁"
        : audit.behaviorVerified
          ? "✅ 已验证"
          : `❌ 缺少 ${audit.evidence.missingTokens.join("、") || "测试"}`;
    return `| ${escapeCell(source.journey)} | ${escapeCell(source.domain)} | \`${escapeCell(source.ownerId)}\` | ${escapeCell(source.currentContext.join("、"))} | ${escapeCell(evidence)} | ${audit.implementationComplete ? "✅ 已接入" : "❌ 缺失"} | ${escapeCell(behaviorStatus)} |`;
  }),
  "",
  "## 用户旅程覆盖矩阵",
  "",
  "| 旅程 | 路由 | 领域 | Current Context | Semantic Events | 自动化证据 | 结构状态 | 行为状态 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ...routeAudits.map((audit) => {
    const route = audit.route;
    const behaviorStatus =
      route.verification !== "behavior"
        ? "⚪ 非关键行为门禁"
        : audit.behaviorVerified
          ? "✅ 已验证"
          : `❌ 缺少 ${audit.evidence.missingTokens.join("、") || "测试"}`;
    return `| ${escapeCell(route.journey)} | \`${escapeCell(route.path)}\` | ${escapeCell(route.domain)} | ${escapeCell(detailCell(audit))} | ${escapeCell(eventCell(audit))} | ${escapeCell(evidenceCell(audit))} | ${audit.implementationComplete ? "✅ 已接入" : "❌ 缺失"} | ${escapeCell(behaviorStatus)} |`;
  }),
  "",
  "## 捕获边界",
  "",
  "- Settings 只捕获当前分类、布局和忙碌状态，不捕获 token、密钥或具体敏感配置值。",
  "- 路由查询参数使用白名单；认证 token 和未声明参数不会进入 Context。",
  "- 播放器按秒更新播放位置，并捕获活动片段、播放/暂停、倍速、播放来源、队列和循环状态；有句子边界的重播产生 `media.segment_replayed.v1`，普通播放器主动回退产生 `media.playback_rewound.v1`。",
  "- Review 记录用户真正提交的 `got_it` / `still_unclear` 等语义行为；页面渲染或时间戳变化本身不算 Event。",
  "- Hub 面向助手的序列化同时包含 Current Context、companion Sources、近期 Events 和 Derived Signals；Signal 不携带内部 Event ID，且仍经过敏感字段清理与总文本预算。",
  "- 所有 V1 数据留在设备本地内存和短时间线；本报告不引入后端持久化、跨设备同步或浏览器扩展控制。",
  "",
  "## 缺口与验证风险",
  "",
];

if (hardGaps.length === 0) {
  reportLines.push("- 没有发现目录 Contract 的实现缺口。", "");
} else {
  reportLines.push(...hardGaps.map((gap) => `- ❌ ${gap}`), "");
}

const structuralOnlyRoutes = routeAudits.filter(
  (audit) => audit.route.verification !== "behavior",
);
reportLines.push(
  `- ${structuralOnlyRoutes.length} 个旅程当前只受结构 Contract 约束，不计入“行为已验证”；它们已接入 Context，但仍可能存在交互触发层面的回归风险。`,
  ...(structuralOnlyRoutes.length > 0
    ? [
        `- 后续行为门禁候选：${structuralOnlyRoutes.map((audit) => `\`${audit.route.path}\``).join("、")}。`,
      ]
    : []),
  "",
  "## 自动检查",
  "",
  "```bash",
  "pnpm context:coverage",
  "pnpm context:coverage:check",
  "pnpm --filter @lumoralingo/desktop test:context-contract-harness",
  "pnpm --filter @lumoralingo/desktop test:e2e:context-inspector",
  "```",
  "",
  "`context:coverage:check` 直接检查产品路由登记、详细 Source、必需字段、事件工厂、领域事件发出点和关键旅程的行为断言，不依赖本地报告存在；`context:coverage` 额外刷新本地报告。Desktop contract harness 则通过测试动作前后快照验证 Context 确实发生了语义变化，并在失败时保留状态与截图。",
  "",
);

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
    `Context coverage: ${routeAudits.length} journeys, ${implementedDetailCount}/${expectedDetailCount} detailed sources, ${implementedEventContractCount}/${eventContractCount} event contracts, ${hardGaps.length} blockers.`,
  );
}
