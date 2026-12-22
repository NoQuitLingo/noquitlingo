import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  openSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isCatalogCopyFile,
  stagedCatalogContractChanged,
} from "./staged-catalogs.mjs";

const ROOT_JS_CONFIG_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
]);

const PYTHON_CONFIG_FILES = new Set([
  ".python-version",
  "alembic.ini",
  "apps/backend/package.json",
  "pyproject.toml",
  "pytest.ini",
  "uv.lock",
]);

const PRE_COMMIT_LOG_GIT_PATH = "lumoralingo-hook-logs/pre-commit.log";
const RUNTIME_SOURCE_DIR = "deploy/self-host/";
const PREFLIGHT_COMMANDS = new Set([
  "format:staged",
  "runtime:version",
  "language-core:extension",
]);

const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/i;
const TEST_FILE_RE = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/i;
const PRETTIER_FILE_RE =
  /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|mdx?|html?|css|scss|less|graphql|gql)$/i;

function startsWithAny(filePath, prefixes) {
  return prefixes.some((prefix) => filePath.startsWith(prefix));
}

export function normalizeGitPath(filePath) {
  return filePath.replace(/\\/g, "/").trim();
}

function normalizeFiles(files) {
  const seen = new Set();
  return files.map(normalizeGitPath).filter((file) => {
    if (!file || seen.has(file)) {
      return false;
    }
    seen.add(file);
    return true;
  });
}

function isRootJsConfig(filePath) {
  return ROOT_JS_CONFIG_FILES.has(filePath);
}

function isWebScopeFile(filePath) {
  return (
    isRootJsConfig(filePath) ||
    startsWithAny(filePath, [
      "apps/web/",
      "packages/api/",
      "packages/i18n/",
      "packages/shared/",
      "packages/store/",
      "packages/ui-tokens/",
    ])
  );
}

function isWebSourceFile(filePath) {
  return filePath.startsWith("apps/web/src/");
}

function isCodeFile(filePath) {
  return CODE_FILE_RE.test(filePath);
}

function isTestFile(filePath) {
  return TEST_FILE_RE.test(filePath);
}

function isPrettierFile(filePath) {
  return PRETTIER_FILE_RE.test(filePath);
}

function toPackagePath(filePath, packageRoot) {
  return filePath.slice(`${packageRoot}/`.length);
}

function isCrossFrontendImpactFile(filePath) {
  return (
    isRootJsConfig(filePath) ||
    (!isCatalogCopyFile(filePath) &&
      !isTestFile(filePath) &&
      !filePath.endsWith(".md") &&
      startsWithAny(filePath, [
        "packages/api/",
        "packages/i18n/",
        "packages/shared/",
        "packages/store/",
        "packages/ui-tokens/",
      ]))
  );
}

function isI18nProductSurfaceFile(filePath) {
  if (filePath.startsWith("packages/i18n/")) return false;
  if (!isCodeFile(filePath) || isTestFile(filePath)) return false;
  if (/\.(?:spec|stories)\.[cm]?[jt]sx?$/i.test(filePath)) return false;
  return startsWithAny(filePath, [
    "apps/desktop/src/",
    "apps/mobile/app/",
    "apps/mobile/src/",
    "apps/web/src/",
    "packages/shared/src/",
  ]);
}

function isWebE2eSpecFile(filePath) {
  return (
    filePath.startsWith("apps/web/e2e/") &&
    /\.spec\.[cm]?[jt]s$/i.test(filePath)
  );
}

function isWebBroadImpactFile(filePath) {
  if (
    !filePath.startsWith("apps/web/") ||
    filePath.endsWith(".md") ||
    isTestFile(filePath)
  ) {
    return false;
  }

  if (filePath.startsWith("apps/web/src/")) {
    return (
      filePath.startsWith("apps/web/src/test/") ||
      filePath.startsWith("apps/web/src/context/") ||
      filePath === "apps/web/src/types/schema.d.ts" ||
      /^apps\/web\/src\/(?:App|main)\.[cm]?[jt]sx?$/.test(filePath)
    );
  }

  return true;
}

function isMobileBroadImpactFile(filePath) {
  if (
    !filePath.startsWith("apps/mobile/") ||
    filePath.endsWith(".md") ||
    isTestFile(filePath)
  ) {
    return false;
  }

  if (
    filePath.startsWith("apps/mobile/app/") ||
    filePath.startsWith("apps/mobile/src/")
  ) {
    return (
      filePath.startsWith("apps/mobile/src/test/") ||
      /^apps\/mobile\/app\/_layout\.[cm]?[jt]sx?$/.test(filePath)
    );
  }

  return true;
}

function isWebRelatedCodeFile(filePath) {
  if (filePath.startsWith("apps/web/scripts/")) return isTestFile(filePath);
  return (
    filePath.startsWith("apps/web/src/") &&
    isCodeFile(filePath) &&
    !isWebBroadImpactFile(filePath)
  );
}

function isMobileRelatedCodeFile(filePath) {
  if (filePath.startsWith("apps/mobile/scripts/")) return isTestFile(filePath);
  return (
    startsWithAny(filePath, ["apps/mobile/app/", "apps/mobile/src/"]) &&
    isCodeFile(filePath) &&
    !isMobileBroadImpactFile(filePath)
  );
}

function isWebPwaSpecFile(filePath) {
  return (
    filePath.startsWith("apps/web/e2e-pwa/") &&
    /\.spec\.[cm]?[jt]s$/i.test(filePath)
  );
}

function isWebBehaviorTestFile(filePath) {
  return /\.behavior\.test\.[cm]?[jt]sx?$/i.test(filePath);
}

function isMobileJestTestFile(filePath) {
  return /\.jest\.test\.[cm]?[jt]sx?$/i.test(filePath);
}

function isMobileScopeFile(filePath) {
  return (
    isRootJsConfig(filePath) ||
    startsWithAny(filePath, [
      "apps/mobile/",
      "packages/api/",
      "packages/i18n/",
      "packages/shared/",
      "packages/store/",
      "packages/ui-tokens/",
    ])
  );
}

function isMobileCodeFile(filePath) {
  return startsWithAny(filePath, [
    "apps/mobile/app/",
    "apps/mobile/src/",
    "apps/mobile/scripts/",
    "apps/mobile/global.css",
    "apps/mobile/tailwind.config",
    "apps/mobile/package.json",
  ]);
}

function isTokenFile(filePath) {
  return startsWithAny(filePath, [
    "packages/ui-tokens/config/",
    "packages/ui-tokens/generated/",
    "packages/ui-tokens/scripts/",
    "packages/ui-tokens/tokens/",
    "packages/ui-tokens/package.json",
    "packages/ui-tokens/token-migration-allowlist.json",
  ]);
}

function isPythonFile(filePath) {
  return (
    filePath.endsWith(".py") &&
    startsWithAny(filePath, [
      "alembic/",
      "app/",
      "packages/python/",
      "scripts/",
      "tests/",
    ])
  );
}

function isPythonScopeFile(filePath) {
  return isPythonFile(filePath) || PYTHON_CONFIG_FILES.has(filePath);
}

function isBackendSecurityFile(filePath) {
  return startsWithAny(filePath, [
    "app/api/deps/",
    "app/api/routers/",
    "app/api/security/",
    "scripts/security/",
  ]);
}

function isFrontendEndpointFile(filePath) {
  return (
    startsWithAny(filePath, [
      "apps/web/src/api/",
      "apps/mobile/src/api/",
      "apps/mobile/src/services/",
      "scripts/security/",
    ]) || filePath.startsWith("apps/web/src/utils/backendEndpoint")
  );
}

function isWebFullE2eScopeFile(filePath) {
  return (
    filePath.startsWith("apps/web/playwright.config") ||
    (filePath.startsWith("apps/web/e2e/") && !isWebE2eSpecFile(filePath)) ||
    filePath === "apps/web/src/api/reading.ts" ||
    filePath === "apps/web/src/utils/readingContentAdapter.ts"
  );
}

function isWebBootstrapE2eScopeFile(filePath) {
  if (isTestFile(filePath)) return false;
  return (
    isRootJsConfig(filePath) ||
    filePath.startsWith("apps/web/src/context/") ||
    /^apps\/web\/src\/(App|main)\.[jt]sx?$/.test(filePath) ||
    filePath.startsWith("packages/shared/src/hooks/") ||
    filePath.startsWith("packages/shared/src/preferences/") ||
    filePath.startsWith("packages/api/src/endpoints/")
  );
}

function isDesktopScopeFile(filePath) {
  return startsWithAny(filePath, [
    "apps/desktop/src/",
    "apps/desktop/scripts/",
    "apps/desktop/package.json",
    "apps/desktop/electron-builder",
    "apps/desktop/electron.vite.config",
  ]);
}

function isTestToolingFile(filePath) {
  return /^scripts\/(?:run-(?:test-ci|vitest|jest|playwright)|test-output|__tests__\/test-output\.test)\.mjs$/.test(
    filePath,
  );
}

function isHookFile(filePath) {
  return (
    filePath.startsWith("scripts/git-hooks/") ||
    filePath.startsWith("scripts/install-git-hooks") ||
    filePath.startsWith("scripts/format-staged")
  );
}

function isScopeFile(scope, filePath) {
  switch (scope) {
    case "api":
      return filePath.startsWith("packages/api/");
    case "backend-security":
      return isBackendSecurityFile(filePath);
    case "desktop":
      return isDesktopScopeFile(filePath);
    case "frontend-endpoint":
      return isFrontendEndpointFile(filePath);
    case "hook":
      return isHookFile(filePath);
    case "i18n":
      return (
        filePath.startsWith("packages/i18n/") ||
        isI18nProductSurfaceFile(filePath)
      );
    case "mobile":
      return isMobileScopeFile(filePath);
    case "python":
      return isPythonScopeFile(filePath);
    case "shared":
      return (
        filePath.startsWith("packages/shared/") ||
        filePath.startsWith("packages/language-core/")
      );
    case "store":
      return filePath.startsWith("packages/store/");
    case "tokens":
      return isTokenFile(filePath);
    case "web":
      return isWebScopeFile(filePath);
    default:
      return false;
  }
}

function command(id, command, scopes) {
  return { id, command, scopes };
}

function frontendImpact(stagedFiles, deletedFiles, catalogContractChanged) {
  const cross =
    catalogContractChanged || stagedFiles.some(isCrossFrontendImpactFile);
  const deleted = new Set(deletedFiles);
  const web =
    cross ||
    stagedFiles.some(
      (file) =>
        isWebBroadImpactFile(file) ||
        (deleted.has(file) && isWebSourceFile(file) && isCodeFile(file)),
    );
  const mobile =
    cross ||
    stagedFiles.some(
      (file) =>
        isMobileBroadImpactFile(file) ||
        (deleted.has(file) && isMobileRelatedCodeFile(file)),
    );
  const browser = stagedFiles.some(
    (file) =>
      isWebFullE2eScopeFile(file) ||
      (deleted.has(file) && isWebE2eSpecFile(file)),
  );
  const pwa = stagedFiles.some(
    (file) =>
      file.startsWith("apps/web/playwright.pwa.config") ||
      (file.startsWith("apps/web/e2e-pwa/") &&
        (deleted.has(file) || !isWebPwaSpecFile(file))),
  );
  return { web, mobile, browser, pwa };
}

function typecheck(client) {
  return command(
    `${client}:typecheck`,
    [
      "pnpm",
      "exec",
      "turbo",
      "run",
      "typecheck",
      `--filter=@noquitlingo/${client}`,
      "--concurrency=1",
    ],
    [client],
  );
}

function vitestCheck(id, owner, files, extra = []) {
  const paths = files.map((file) =>
    toPackagePath(
      file,
      `${["web", "mobile"].includes(owner) ? "apps" : "packages"}/${owner}`,
    ),
  );
  const hasTest = files.some(isTestFile);
  const args = files.every(isTestFile)
    ? ["run", ...paths]
    : ["related", ...paths, "--run", ...(hasTest ? [] : ["--passWithNoTests"])];
  return command(
    id,
    [
      "pnpm",
      "--filter",
      `@noquitlingo/${owner}`,
      "exec",
      "vitest",
      ...args,
      ...extra,
    ],
    [owner],
  );
}

export function planPreCommitCommands(
  files,
  {
    deletedFiles = [],
    runtimeSourceChanged = false,
    catalogContractChanged = false,
  } = {},
) {
  const stagedFiles = normalizeFiles(files);
  const deletedFileSet = new Set(normalizeFiles(deletedFiles));
  const activeFiles = stagedFiles.filter((file) => !deletedFileSet.has(file));
  const commands = [];
  const stagedPythonFiles = activeFiles.filter(isPythonFile);
  const hasPythonConfig = stagedFiles.some((file) =>
    PYTHON_CONFIG_FILES.has(file),
  );
  const add = (nextCommand) => {
    if (!commands.some((existing) => existing.id === nextCommand.id)) {
      commands.push(nextCommand);
    }
  };

  if (
    runtimeSourceChanged ||
    stagedFiles.some((file) => file.startsWith(RUNTIME_SOURCE_DIR))
  ) {
    add(
      command(
        "runtime:version",
        ["uv", "run", "--no-project", "python", "scripts/self_host_runtime.py"],
        [],
      ),
    );
  }

  if (activeFiles.some(isPrettierFile)) {
    add(command("format:staged", ["pnpm", "format:staged:check"], []));
  }

  const impact = frontendImpact(
    stagedFiles,
    deletedFileSet,
    catalogContractChanged,
  );
  const webFiles = activeFiles.filter(isWebRelatedCodeFile);
  const webLint = activeFiles.filter(
    (file) => file.startsWith("apps/web/") && isCodeFile(file),
  );
  if (webLint.length)
    add(
      command(
        "web:lint-staged",
        [
          "pnpm",
          "--filter",
          "@noquitlingo/web",
          "exec",
          "eslint",
          "--cache",
          "--cache-strategy",
          "content",
          "--cache-location",
          "../../node_modules/.cache/eslint/web",
          ...webLint.map((f) => toPackagePath(f, "apps/web")),
        ],
        ["web"],
      ),
    );
  if (impact.web || webFiles.length) add(typecheck("web"));
  const webNode = webFiles.filter((file) => !isWebBehaviorTestFile(file));
  const webUi = webFiles.filter(
    (file) => !isTestFile(file) || isWebBehaviorTestFile(file),
  );
  if (webNode.length) add(vitestCheck("web:test-related", "web", webNode));
  if (webUi.length)
    add(
      vitestCheck("web:test-ui-related", "web", webUi, [
        "--config",
        "vitest.ui.config.ts",
      ]),
    );
  if (activeFiles.some(isWebSourceFile)) {
    for (const script of [
      "lint:colors",
      "lint:asset-url",
      "lint:local-network",
    ]) {
      add(
        command(
          "web:" + script.replace(":", "-"),
          ["pnpm", "--filter", "@noquitlingo/web", "run", script],
          script === "lint:local-network" ? ["web", "shared"] : ["web"],
        ),
      );
    }
  }

  const mobileFiles = activeFiles.filter(isMobileRelatedCodeFile);
  if (impact.mobile || mobileFiles.length) add(typecheck("mobile"));
  const mobileVitest = mobileFiles.filter(
    (file) => !isMobileJestTestFile(file),
  );
  const mobileJest = mobileFiles.filter(
    (file) => !isTestFile(file) || isMobileJestTestFile(file),
  );
  if (mobileVitest.length)
    add(vitestCheck("mobile:test-related", "mobile", mobileVitest));
  if (mobileJest.length) {
    const direct = mobileJest.every(isTestFile);
    add(
      command(
        "mobile:test-jest-related",
        [
          "pnpm",
          "--filter",
          "@noquitlingo/mobile",
          "run",
          "test:jest",
          direct ? "--runTestsByPath" : "--findRelatedTests",
          ...mobileJest.map((f) => toPackagePath(f, "apps/mobile")),
          ...(mobileJest.some(isTestFile) ? [] : ["--passWithNoTests"]),
        ],
        ["mobile"],
      ),
    );
  }
  if (activeFiles.some(isMobileCodeFile))
    add(
      command(
        "mobile:lint",
        ["pnpm", "--filter", "@noquitlingo/mobile", "lint"],
        ["mobile"],
      ),
    );

  const languageInputs = stagedFiles.filter(
    (file) =>
      file.startsWith("packages/language-core/") ||
      file === "scripts/generate-language-core.py" ||
      file === "app/language_core/_generated.py",
  );
  // The archive also includes the workspace license and any package README.
  if (
    stagedFiles.includes("LICENSE") ||
    languageInputs.some(
      (file) => !file.startsWith("packages/language-core/test/"),
    )
  ) {
    add(
      command(
        "language-core:extension",
        ["pnpm", "language:check-extension"],
        ["shared"],
      ),
    );
  }
  if (languageInputs.length) {
    add(
      command(
        "language-core:generated",
        ["uv", "run", "python", "scripts/generate-language-core.py", "--check"],
        ["shared"],
      ),
    );
    add(
      command(
        "language-core:test",
        ["pnpm", "--filter", "@noquitlingo/language-core", "test"],
        ["shared"],
      ),
    );
  }
  for (const owner of ["api", "shared", "i18n"]) {
    const sources = activeFiles.filter(
      (file) =>
        file.startsWith(`packages/${owner}/src/`) &&
        isCodeFile(file) &&
        !file.includes("/generated/") &&
        !file.endsWith(".d.ts") &&
        file !== `packages/${owner}/src/index.ts` &&
        !(owner === "i18n" && /\/catalog(?:s|Loaders)\.ts$/.test(file)),
    );
    if (sources.length)
      add(vitestCheck(`${owner}:test-related`, owner, sources));
  }
  if (stagedFiles.some(isTokenFile)) {
    for (const script of ["tokens:validate", "tokens:check-generated"])
      add(
        command(
          script,
          ["pnpm", "--filter", "@noquitlingo/ui-tokens", "run", script],
          ["tokens"],
        ),
      );
    const tests = activeFiles.filter(
      (file) =>
        file.startsWith("packages/ui-tokens/scripts/__tests__/") &&
        isTestFile(file),
    );
    if (tests.length)
      add(
        command("tokens:test-staged", ["node", "--test", ...tests], ["tokens"]),
      );
  }
  if (stagedFiles.some((file) => file.startsWith("packages/i18n/"))) {
    add(
      command(
        "i18n:catalogs-staged",
        ["node", "scripts/git-hooks/staged-catalogs.mjs"],
        [],
      ),
    );
  }
  const copyGuardChanged = stagedFiles.includes(
    "packages/i18n/scripts/check-product-copy.mjs",
  );
  if (copyGuardChanged || activeFiles.some(isI18nProductSurfaceFile)) {
    add(
      command(
        "i18n:product-copy",
        [
          "node",
          "packages/i18n/scripts/check-product-copy.mjs",
          ...(copyGuardChanged ? [] : ["--staged"]),
        ],
        copyGuardChanged ? ["i18n"] : [],
      ),
    );
  }

  if (stagedPythonFiles.length > 0) {
    add(
      command(
        "python:ruff-format",
        ["uv", "run", "ruff", "format", "--check", ...stagedPythonFiles],
        ["python"],
      ),
    );
  }

  if (stagedPythonFiles.length > 0 || hasPythonConfig) {
    add(
      command(
        "python:ruff",
        [
          "uv",
          "run",
          "ruff",
          "check",
          ...(stagedPythonFiles.length > 0 ? stagedPythonFiles : ["."]),
        ],
        ["python"],
      ),
    );
  }

  if (stagedFiles.some(isBackendSecurityFile)) {
    add(
      command(
        "backend:route-auth-policy",
        [
          "uv",
          "run",
          "pytest",
          "tests/security/test_route_auth_policy.py",
          "-q",
        ],
        ["backend-security", "python"],
      ),
    );
    add(
      command(
        "backend:route-auth-audit",
        ["uv", "run", "python", "scripts/security/route_auth_audit.py"],
        ["backend-security", "python"],
      ),
    );
  }

  if (stagedFiles.some(isFrontendEndpointFile)) {
    add(
      command(
        "security:frontend-endpoint-audit",
        ["uv", "run", "python", "scripts/security/frontend_endpoint_audit.py"],
        ["frontend-endpoint", "python"],
      ),
    );
  }

  const stagedWebE2eSpecs = activeFiles.filter(isWebE2eSpecFile);
  if (stagedWebE2eSpecs.length > 0) {
    add(
      command(
        "web:test-e2e-related",
        [
          "pnpm",
          "--filter",
          "@noquitlingo/web",
          "exec",
          "playwright",
          "test",
          ...stagedWebE2eSpecs.map((file) => toPackagePath(file, "apps/web")),
        ],
        ["web"],
      ),
    );
  }

  const pwaSpecs = activeFiles.filter(isWebPwaSpecFile);
  if (pwaSpecs.length) {
    // The PWA spec server previews dist, not source. Never test a stale build.
    add(
      command(
        "web:pwa-build",
        ["pnpm", "--filter", "@noquitlingo/web", "build"],
        ["web"],
      ),
    );
    add(
      command(
        "web:test-e2e-pwa-related",
        [
          "pnpm",
          "--filter",
          "@noquitlingo/web",
          "exec",
          "playwright",
          "test",
          "--config",
          "playwright.pwa.config.ts",
          ...pwaSpecs.map((file) => toPackagePath(file, "apps/web")),
        ],
        ["web"],
      ),
    );
  }

  if (stagedFiles.some(isWebBootstrapE2eScopeFile)) {
    add(
      command(
        "web:test-e2e-bootstrap",
        ["pnpm", "--filter", "@noquitlingo/web", "test:e2e:bootstrap"],
        ["web"],
      ),
    );
  }

  const desktopChanged = stagedFiles.some(isDesktopScopeFile);
  if (
    desktopChanged ||
    catalogContractChanged ||
    stagedFiles.some(
      (f) => f.startsWith("packages/i18n/") && isCrossFrontendImpactFile(f),
    )
  ) {
    add(
      command(
        "desktop:typecheck",
        ["pnpm", "--filter", "@noquitlingo/desktop", "typecheck"],
        ["desktop"],
      ),
    );
  }

  if (stagedFiles.some(isTestToolingFile)) {
    add(
      command(
        "tooling:test-output",
        ["node", "--test", "scripts/__tests__/test-output.test.mjs"],
        ["hook"],
      ),
    );
  }

  if (stagedFiles.some(isHookFile)) {
    add(
      command(
        "hooks:test",
        [
          "node",
          "--test",
          "scripts/format-staged.test.mjs",
          "scripts/install-git-hooks.test.mjs",
          "scripts/git-hooks/pre-commit-gate.test.mjs",
          "scripts/git-hooks/staged-catalogs.test.mjs",
        ],
        ["hook"],
      ),
    );
  }

  return commands;
}

function getTriggeredScopes(plannedCommands) {
  const scopes = new Set();
  for (const plannedCommand of plannedCommands) {
    for (const scope of plannedCommand.scopes) {
      scopes.add(scope);
    }
  }
  return scopes;
}

export function getRelatedUnstagedChangesForStagedFiles({
  stagedFiles = [],
  unstagedFiles = [],
  untrackedFiles = [],
  plannedCommands = planPreCommitCommands(stagedFiles),
} = {}) {
  const triggeredScopes = getTriggeredScopes(plannedCommands);
  const seen = new Set();

  return normalizeFiles([...unstagedFiles, ...untrackedFiles]).filter(
    (file) => {
      if (seen.has(file)) {
        return false;
      }

      const shouldBlock = [...triggeredScopes].some((scope) =>
        isScopeFile(scope, file),
      );
      if (shouldBlock) {
        seen.add(file);
      }
      return shouldBlock;
    },
  );
}

export function formatBlockingChangesMessage(files) {
  const list = normalizeFiles(files)
    .map((file) => `  - ${file}`)
    .join("\n");

  return [
    "pre-commit warning: unstaged or untracked files in triggered pre-commit scopes were found.",
    list,
    "Local gates run against the shared working tree, so results may include changes outside this commit.",
  ].join("\n");
}

function runGit(args, { cwd = process.cwd(), stdio = "pipe" } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed${result.stderr ? `: ${result.stderr}` : ""}`,
    );
  }

  return result.stdout ?? "";
}

function splitGitOutput(output) {
  return output.split("\0").map(normalizeGitPath).filter(Boolean);
}

function getRepoRoot(cwd = process.cwd()) {
  return runGit(["rev-parse", "--show-toplevel"], { cwd }).trim();
}

function getChangedFiles(args, cwd) {
  return splitGitOutput(runGit(args, { cwd }));
}

function quoteForWindowsCmd(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_@./:=+,-]+$/.test(text)) {
    return text;
  }
  return `"${text.replace(/%/g, "%%").replace(/"/g, '\\"')}"`;
}

export function getSpawnInvocation(
  command,
  { platform = process.platform } = {},
) {
  const [commandName, ...args] = command;

  if (platform === "win32" && ["pnpm", "uv"].includes(commandName)) {
    return {
      command: "cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        [commandName, ...args.map(quoteForWindowsCmd)].join(" "),
      ],
    };
  }

  return { command: commandName, args };
}

function appendHookLog(logFd, text) {
  writeSync(logFd, text, null, "utf8");
}

function formatDuration(durationMs) {
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}s`;
}

function createPreCommitLog(repoRoot) {
  const gitPath = runGit(["rev-parse", "--git-path", PRE_COMMIT_LOG_GIT_PATH], {
    cwd: repoRoot,
  }).trim();
  const logPath = isAbsolute(gitPath) ? gitPath : resolve(repoRoot, gitPath);

  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(
    logPath,
    [
      "LumoraLingo pre-commit gate log",
      `started_at: ${new Date().toISOString()}`,
      `repo: ${normalizeGitPath(repoRoot)}`,
      "",
    ].join("\n"),
    { encoding: "utf8", mode: 0o600 },
  );

  return {
    logFd: openSync(logPath, "a"),
    logPath,
  };
}

export async function runLoggedCommand(
  plannedCommand,
  cwd,
  {
    logFd,
    now = () => Date.now(),
    platform = process.platform,
    spawnProcess = spawn,
  } = {},
) {
  if (!Number.isInteger(logFd)) {
    throw new TypeError(
      "runLoggedCommand requires an open log file descriptor",
    );
  }

  const invocation = getSpawnInvocation(plannedCommand.command, { platform });
  const startedAt = now();
  const chunks = [];
  let childResult;
  try {
    childResult = await new Promise((resolveChild) => {
      let settled = false;
      const settle = (result) => {
        if (settled) return;
        settled = true;
        resolveChild(result);
      };
      const child = spawnProcess(invocation.command, invocation.args, {
        cwd,
        stdio: ["inherit", "pipe", "pipe"],
        windowsHide: true,
      });
      child.stdout?.on("data", (chunk) => chunks.push(chunk));
      child.stderr?.on("data", (chunk) => chunks.push(chunk));
      child.once("error", (error) => settle({ error, status: null }));
      child.once("close", (status, signal) => settle({ signal, status }));
    });
  } catch (error) {
    childResult = { error, status: null };
  }

  const durationMs = Math.max(0, now() - startedAt);
  const status = childResult.error ? 1 : (childResult.status ?? 1);
  const output = chunks.map((chunk) => chunk.toString()).join("");
  const outputTerminator =
    output.length === 0 || output.endsWith("\n") ? "" : "\n";
  const spawnError = childResult.error
    ? `spawn_error: ${childResult.error.message}\n`
    : "";
  appendHookLog(
    logFd,
    [
      `===== ${plannedCommand.id} =====`,
      `command: ${plannedCommand.command.join(" ")}`,
      `started_at: ${new Date(startedAt).toISOString()}`,
      "output:",
      "",
      `${output}${outputTerminator}${spawnError}`,
      `result: ${status === 0 ? "PASS" : "FAIL"}`,
      `exit_code: ${status}`,
      `duration: ${formatDuration(durationMs)}`,
      "",
      "",
    ].join("\n"),
  );

  return { durationMs, status };
}

function isExclusivePreCommitCommand(plannedCommand) {
  return plannedCommand.id.startsWith("web:test-e2e");
}

function isTestLaneCommand(plannedCommand) {
  return (
    plannedCommand.id.includes(":test") ||
    plannedCommand.id === "hooks:test" ||
    plannedCommand.id === "backend:route-auth-policy"
  );
}

async function runCommandSequence(commands, runCommand) {
  const results = [];
  for (const plannedCommand of commands) {
    const result = await runCommand(plannedCommand);
    results.push({ plannedCommand, result });
    if (result.status !== 0) break;
  }
  return results;
}

export async function runPlannedCommands(plannedCommands, runCommand) {
  const preflight = plannedCommands.filter((plannedCommand) =>
    PREFLIGHT_COMMANDS.has(plannedCommand.id),
  );
  const exclusive = plannedCommands.filter(isExclusivePreCommitCommand);
  const regular = plannedCommands.filter(
    (plannedCommand) =>
      !PREFLIGHT_COMMANDS.has(plannedCommand.id) &&
      !isExclusivePreCommitCommand(plannedCommand),
  );
  const testLane = regular.filter(isTestLaneCommand);
  const staticLane = regular.filter(
    (plannedCommand) => !isTestLaneCommand(plannedCommand),
  );
  const order = new Map(
    plannedCommands.map((plannedCommand, index) => [plannedCommand, index]),
  );
  const sortResults = (results) =>
    results.sort(
      (left, right) =>
        order.get(left.plannedCommand) - order.get(right.plannedCommand),
    );

  const preflightResults = await runCommandSequence(preflight, runCommand);
  if (preflightResults.some(({ result }) => result.status !== 0)) {
    return sortResults(preflightResults);
  }

  const laneResults = (
    await Promise.all([
      runCommandSequence(staticLane, runCommand),
      runCommandSequence(testLane, runCommand),
    ])
  ).flat();
  const completed = [...preflightResults, ...laneResults];
  if (laneResults.some(({ result }) => result.status !== 0)) {
    return sortResults(completed);
  }

  completed.push(...(await runCommandSequence(exclusive, runCommand)));
  return sortResults(completed);
}

export async function runPreCommitGate({ cwd = process.cwd() } = {}) {
  const repoRoot = getRepoRoot(cwd);
  // Treat renames as a removal and an addition, including renames out of a gated directory.
  const stagedFiles = getChangedFiles(
    [
      "diff",
      "--cached",
      "--no-renames",
      "--name-only",
      "--diff-filter=ACDMRT",
      "-z",
    ],
    repoRoot,
  );
  const deletedFiles = getChangedFiles(
    [
      "diff",
      "--cached",
      "--no-renames",
      "--name-only",
      "--diff-filter=D",
      "-z",
    ],
    repoRoot,
  );
  const catalogContractChanged =
    stagedFiles.some(isCatalogCopyFile) &&
    stagedCatalogContractChanged(repoRoot);
  const impact = frontendImpact(
    stagedFiles,
    deletedFiles,
    catalogContractChanged,
  );
  const broaderChecks = [];
  if (
    impact.web ||
    impact.mobile ||
    stagedFiles.some((file) => isTestToolingFile(file) && !isTestFile(file))
  )
    broaderChecks.push("pnpm test:ci");
  if (impact.browser)
    broaderChecks.push("pnpm --filter @noquitlingo/web test:e2e");
  if (impact.pwa)
    broaderChecks.push(
      "pnpm --filter @noquitlingo/web build && pnpm --filter @noquitlingo/web exec playwright test --config playwright.pwa.config.ts",
    );
  const followup = broaderChecks.length
    ? `pre-commit: broad frontend change; only focused checks run here. Verify the final revision separately: ${broaderChecks.join("; ")}`
    : null;
  if (followup) console.log(followup);
  const plannedCommands = planPreCommitCommands(stagedFiles, {
    deletedFiles,
    catalogContractChanged,
  });
  if (plannedCommands.length === 0) {
    console.log("pre-commit: no staged files require local gates; skipping.");
    return 0;
  }

  const unstagedFiles = getChangedFiles(
    ["diff", "--name-only", "--diff-filter=ACDMRT", "-z"],
    repoRoot,
  );
  const untrackedFiles = getChangedFiles(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    repoRoot,
  );
  const relatedUnstagedFiles = getRelatedUnstagedChangesForStagedFiles({
    stagedFiles,
    unstagedFiles,
    untrackedFiles,
    plannedCommands,
  });

  const { logFd, logPath } = createPreCommitLog(repoRoot);
  const displayLogPath = normalizeGitPath(logPath);
  const gateStartedAt = Date.now();

  try {
    if (followup) appendHookLog(logFd, `${followup}\n`);
    if (relatedUnstagedFiles.length > 0) {
      const warning = formatBlockingChangesMessage(relatedUnstagedFiles);
      console.warn(warning);
      appendHookLog(logFd, `${warning}\n\n`);
    }

    console.log(
      `pre-commit: running ${plannedCommands.length} local gate(s) in two bounded lanes; detailed output is captured.`,
    );
    const commandResults = await runPlannedCommands(
      plannedCommands,
      async (plannedCommand) => {
        const index = plannedCommands.indexOf(plannedCommand);
        console.log(
          `pre-commit: [${index + 1}/${plannedCommands.length}] ${plannedCommand.id} ... START`,
        );
        const result = await runLoggedCommand(plannedCommand, repoRoot, {
          logFd,
        });
        console.log(
          `pre-commit: [${index + 1}/${plannedCommands.length}] ${plannedCommand.id} ... ${result.status === 0 ? "PASS" : "FAIL"} (${formatDuration(result.durationMs)})`,
        );
        return result;
      },
    );
    const failedCommand = commandResults.find(
      ({ result }) => result.status !== 0,
    );
    if (failedCommand) {
      const summary = `pre-commit: FAIL (${failedCommand.plannedCommand.id}); full log: ${displayLogPath}`;
      console.error(summary);
      if (failedCommand.plannedCommand.id === "language-core:extension") {
        console.error(
          "Check the staged language-core changes. Run pnpm language:sync-extension and commit the extension update first.",
        );
      }
      appendHookLog(logFd, `${summary}\n`);
      return failedCommand.result.status;
    }

    const duration = formatDuration(Date.now() - gateStartedAt);
    const summary = `pre-commit: PASS (${plannedCommands.length}/${plannedCommands.length} gates, ${duration})`;
    console.log(summary);
    console.log(`pre-commit: full log: ${displayLogPath}`);
    appendHookLog(logFd, `${summary}\n`);
    return 0;
  } finally {
    closeSync(logFd);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await runPreCommitGate();
}
