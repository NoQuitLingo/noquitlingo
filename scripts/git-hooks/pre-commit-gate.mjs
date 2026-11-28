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
const PREFLIGHT_COMMANDS = new Set(["format:staged", "runtime:version"]);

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
    startsWithAny(filePath, [
      "packages/api/",
      "packages/i18n/",
      "packages/shared/",
      "packages/store/",
      "packages/ui-tokens/",
    ])
  );
}

function isI18nProductSurfaceFile(filePath) {
  if (filePath.startsWith("packages/i18n/")) return true;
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
  if (!filePath.startsWith("apps/web/")) {
    return false;
  }

  if (isWebE2eSpecFile(filePath)) {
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
  if (!filePath.startsWith("apps/mobile/")) {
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
  return (
    filePath.startsWith("apps/web/src/") &&
    isCodeFile(filePath) &&
    !isWebBroadImpactFile(filePath)
  );
}

function isMobileRelatedCodeFile(filePath) {
  return (
    startsWithAny(filePath, ["apps/mobile/app/", "apps/mobile/src/"]) &&
    isCodeFile(filePath) &&
    !isMobileBroadImpactFile(filePath)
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
      return isI18nProductSurfaceFile(filePath);
    case "mobile":
      return isMobileScopeFile(filePath);
    case "python":
      return isPythonScopeFile(filePath);
    case "shared":
      return filePath.startsWith("packages/shared/");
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

export function planPreCommitCommands(
  files,
  { deletedFiles = [], runtimeSourceChanged = false } = {},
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

  const hasCrossFrontendImpact = stagedFiles.some(isCrossFrontendImpactFile);
  const hasBroadWebImpact =
    stagedFiles.some(isWebBroadImpactFile) ||
    [...deletedFileSet].some(
      (file) => file.startsWith("apps/web/src/") && isCodeFile(file),
    );
  const hasBroadMobileImpact =
    stagedFiles.some(isMobileBroadImpactFile) ||
    [...deletedFileSet].some(
      (file) =>
        startsWithAny(file, ["apps/mobile/app/", "apps/mobile/src/"]) &&
        isCodeFile(file),
    );
  const useFrontendFullGate =
    hasCrossFrontendImpact || (hasBroadWebImpact && hasBroadMobileImpact);

  if (useFrontendFullGate) {
    add(
      command(
        "frontend:full-gate",
        ["pnpm", "test:ci"],
        ["web", "mobile", "api", "shared", "store", "tokens"],
      ),
    );
  } else {
    if (hasBroadWebImpact) {
      add(
        command(
          "web:full-gate",
          [
            "pnpm",
            "exec",
            "turbo",
            "run",
            "test",
            "test:ui",
            "typecheck",
            "lint",
            "--filter=@lumoralingo/web",
            "--concurrency=1",
          ],
          ["web", "mobile", "desktop", "i18n", "shared", "tokens"],
        ),
      );
    }

    if (hasBroadMobileImpact) {
      add(
        command(
          "mobile:full-gate",
          [
            "pnpm",
            "exec",
            "turbo",
            "run",
            "test",
            "test:jest",
            "typecheck",
            "lint",
            "--filter=@lumoralingo/mobile",
            "--concurrency=1",
          ],
          ["mobile", "web", "desktop", "i18n", "shared", "tokens"],
        ),
      );
    }
  }

  if (!useFrontendFullGate && !hasBroadWebImpact) {
    const webRelatedFiles = activeFiles.filter(isWebRelatedCodeFile);
    const webNodeRelatedFiles = webRelatedFiles.filter(
      (file) => !isWebBehaviorTestFile(file),
    );
    const webUiRelatedFiles = webRelatedFiles.filter(
      (file) => !isTestFile(file) || isWebBehaviorTestFile(file),
    );
    const webLintFiles = activeFiles.filter(
      (file) => file.startsWith("apps/web/") && isCodeFile(file),
    );

    if (webLintFiles.length > 0) {
      add(
        command(
          "web:lint-staged",
          [
            "pnpm",
            "--filter",
            "@lumoralingo/web",
            "exec",
            "eslint",
            "--cache",
            "--cache-strategy",
            "content",
            "--cache-location",
            "../../node_modules/.cache/eslint/web",
            ...webLintFiles.map((file) => toPackagePath(file, "apps/web")),
          ],
          ["web"],
        ),
      );
    }

    if (webRelatedFiles.length > 0) {
      add(
        command(
          "web:typecheck",
          [
            "pnpm",
            "exec",
            "turbo",
            "run",
            "typecheck",
            "--filter=@lumoralingo/web",
            "--concurrency=1",
          ],
          ["web"],
        ),
      );
    }

    if (webNodeRelatedFiles.length > 0) {
      add(
        command(
          "web:test-related",
          [
            "pnpm",
            "--filter",
            "@lumoralingo/web",
            "exec",
            "vitest",
            "related",
            ...webNodeRelatedFiles.map((file) =>
              toPackagePath(file, "apps/web"),
            ),
            "--run",
            "--passWithNoTests",
          ],
          ["web"],
        ),
      );
    }

    if (webUiRelatedFiles.length > 0) {
      add(
        command(
          "web:test-ui-related",
          [
            "pnpm",
            "--filter",
            "@lumoralingo/web",
            "exec",
            "vitest",
            "related",
            ...webUiRelatedFiles.map((file) => toPackagePath(file, "apps/web")),
            "--run",
            "--passWithNoTests",
            "--config",
            "vitest.ui.config.ts",
          ],
          ["web"],
        ),
      );
    }

    if (activeFiles.some(isWebSourceFile)) {
      add(
        command(
          "web:lint-colors",
          ["pnpm", "--filter", "@lumoralingo/web", "run", "lint:colors"],
          ["web"],
        ),
      );
      add(
        command(
          "web:lint-asset-url",
          ["pnpm", "--filter", "@lumoralingo/web", "run", "lint:asset-url"],
          ["web"],
        ),
      );
      add(
        command(
          "web:lint-local-network",
          ["pnpm", "--filter", "@lumoralingo/web", "run", "lint:local-network"],
          ["web", "shared"],
        ),
      );
    }
  }

  if (!useFrontendFullGate && !hasBroadMobileImpact) {
    const mobileRelatedFiles = activeFiles.filter(isMobileRelatedCodeFile);
    const mobileVitestRelatedFiles = mobileRelatedFiles.filter(
      (file) => !isMobileJestTestFile(file),
    );
    const mobileJestRelatedFiles = mobileRelatedFiles.filter(
      (file) => !isTestFile(file) || isMobileJestTestFile(file),
    );

    if (mobileRelatedFiles.length > 0) {
      add(
        command(
          "mobile:typecheck",
          [
            "pnpm",
            "exec",
            "turbo",
            "run",
            "typecheck",
            "--filter=@lumoralingo/mobile",
            "--concurrency=1",
          ],
          ["mobile"],
        ),
      );
    }

    if (mobileVitestRelatedFiles.length > 0) {
      add(
        command(
          "mobile:test-related",
          [
            "pnpm",
            "--filter",
            "@lumoralingo/mobile",
            "exec",
            "vitest",
            "related",
            ...mobileVitestRelatedFiles.map((file) =>
              toPackagePath(file, "apps/mobile"),
            ),
            "--run",
            "--passWithNoTests",
            "--dir",
            "src",
          ],
          ["mobile"],
        ),
      );
    }

    if (mobileJestRelatedFiles.length > 0) {
      add(
        command(
          "mobile:test-jest-related",
          [
            "pnpm",
            "--filter",
            "@lumoralingo/mobile",
            "exec",
            "jest",
            "--config",
            "jest.config.cjs",
            "--findRelatedTests",
            ...mobileJestRelatedFiles.map((file) =>
              toPackagePath(file, "apps/mobile"),
            ),
            "--passWithNoTests",
            "--maxWorkers=50%",
            "--workerThreads",
            "--no-watchman",
          ],
          ["mobile"],
        ),
      );
    }

    if (activeFiles.some(isMobileCodeFile)) {
      add(
        command(
          "mobile:lint",
          ["pnpm", "--filter", "@lumoralingo/mobile", "lint"],
          ["mobile"],
        ),
      );
    }
  }

  if (
    !useFrontendFullGate &&
    !hasBroadWebImpact &&
    !hasBroadMobileImpact &&
    activeFiles.some(isI18nProductSurfaceFile)
  ) {
    add(
      command(
        "i18n:lint",
        ["pnpm", "lint:i18n"],
        ["i18n", "web", "mobile", "desktop", "shared"],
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
  const needsFullWebE2e =
    stagedFiles.some(isWebFullE2eScopeFile) ||
    [...deletedFileSet].some((file) => file.startsWith("apps/web/e2e/"));

  if (needsFullWebE2e) {
    add(
      command(
        "web:test-e2e",
        ["pnpm", "--filter", "@lumoralingo/web", "test:e2e"],
        ["web"],
      ),
    );
  } else if (stagedWebE2eSpecs.length > 0) {
    add(
      command(
        "web:test-e2e-related",
        [
          "pnpm",
          "--filter",
          "@lumoralingo/web",
          "exec",
          "playwright",
          "test",
          ...stagedWebE2eSpecs.map((file) => toPackagePath(file, "apps/web")),
        ],
        ["web"],
      ),
    );
  }

  if (stagedFiles.some(isWebBootstrapE2eScopeFile)) {
    add(
      command(
        "web:test-e2e-bootstrap",
        ["pnpm", "--filter", "@lumoralingo/web", "test:e2e:bootstrap"],
        ["web"],
      ),
    );
  }

  if (stagedFiles.some(isDesktopScopeFile)) {
    add(
      command(
        "desktop:typecheck",
        ["pnpm", "--filter", "@lumoralingo/desktop", "typecheck"],
        ["desktop"],
      ),
    );
    add(
      command(
        "desktop:file-system-ipc",
        ["node", "apps/desktop/scripts/file-system-ipc-bounds.test.mjs"],
        ["desktop"],
      ),
    );
    add(
      command(
        "desktop:renderer-polish",
        ["node", "apps/desktop/scripts/renderer-polish-style.test.mjs"],
        ["desktop"],
      ),
    );
    add(
      command(
        "desktop:ipc-security",
        ["node", "apps/desktop/scripts/ipc-security-guards.test.mjs"],
        ["desktop"],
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
        ],
        ["hook"],
      ),
    );
  }

  return commands;
}

function getTriggeredScopes(stagedFiles) {
  const scopes = new Set();
  for (const plannedCommand of planPreCommitCommands(stagedFiles)) {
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
} = {}) {
  const triggeredScopes = getTriggeredScopes(stagedFiles);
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
  return output.split(/\r?\n/).map(normalizeGitPath).filter(Boolean);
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
  return (
    plannedCommand.id.endsWith(":full-gate") ||
    plannedCommand.id.startsWith("web:test-e2e")
  );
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
  const stagedFiles = getChangedFiles(
    ["diff", "--cached", "--name-only", "--diff-filter=ACDMRT"],
    repoRoot,
  );
  const deletedFiles = getChangedFiles(
    ["diff", "--cached", "--name-only", "--diff-filter=D"],
    repoRoot,
  );
  // A rename out of this directory must still trigger the Runtime check.
  const runtimeChanges = getChangedFiles(
    [
      "diff",
      "--cached",
      "--name-only",
      "--no-renames",
      "--",
      RUNTIME_SOURCE_DIR,
    ],
    repoRoot,
  );
  const plannedCommands = planPreCommitCommands(stagedFiles, {
    deletedFiles,
    runtimeSourceChanged: runtimeChanges.length > 0,
  });

  if (plannedCommands.length === 0) {
    console.log("pre-commit: no staged files require local gates; skipping.");
    return 0;
  }

  const unstagedFiles = getChangedFiles(
    ["diff", "--name-only", "--diff-filter=ACDMRT"],
    repoRoot,
  );
  const untrackedFiles = getChangedFiles(
    ["ls-files", "--others", "--exclude-standard"],
    repoRoot,
  );
  const relatedUnstagedFiles = getRelatedUnstagedChangesForStagedFiles({
    stagedFiles,
    unstagedFiles,
    untrackedFiles,
  });

  const { logFd, logPath } = createPreCommitLog(repoRoot);
  const displayLogPath = normalizeGitPath(logPath);
  const gateStartedAt = Date.now();

  try {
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
