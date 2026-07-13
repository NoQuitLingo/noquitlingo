import { spawnSync } from "node:child_process";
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
      "packages/shared/",
      "packages/store/",
      "packages/ui-tokens/",
    ])
  );
}

function isWebSourceFile(filePath) {
  return filePath.startsWith("apps/web/");
}

function isLocalOnlyNetworkContractSourceFile(filePath) {
  return (
    filePath.startsWith("apps/web/") ||
    filePath.startsWith("packages/shared/src/") ||
    filePath === "packages/shared/package.json"
  );
}

function isMobileScopeFile(filePath) {
  return (
    isRootJsConfig(filePath) ||
    startsWithAny(filePath, ["apps/mobile/", "packages/ui-tokens/"])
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

function isWebE2eScopeFile(filePath) {
  return (
    filePath.startsWith("apps/web/e2e/") ||
    filePath.startsWith("apps/web/playwright.config") ||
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
    filePath.startsWith("scripts/install-git-hooks")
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
    case "mobile":
      return isMobileScopeFile(filePath);
    case "python":
      return isPythonScopeFile(filePath);
    case "shared":
      return filePath.startsWith("packages/shared/");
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

export function planPreCommitCommands(files, { deletedFiles = [] } = {}) {
  const stagedFiles = normalizeFiles(files);
  const deletedFileSet = new Set(normalizeFiles(deletedFiles));
  const commands = [];
  const stagedPythonFiles = stagedFiles.filter(
    (file) => isPythonFile(file) && !deletedFileSet.has(file),
  );
  const hasPythonConfig = stagedFiles.some((file) => PYTHON_CONFIG_FILES.has(file));
  const hasWebScope = stagedFiles.some(isWebScopeFile);
  const add = (nextCommand) => {
    if (!commands.some((existing) => existing.id === nextCommand.id)) {
      commands.push(nextCommand);
    }
  };

  if (hasWebScope) {
    add(command("web:test", ["pnpm", "--filter", "@lumoralingo/web", "test"], ["web"]));
    add(
      command(
        "web:test-ui",
        ["pnpm", "--filter", "@lumoralingo/web", "test:ui"],
        ["web"],
      ),
    );
    add(
      command(
        "web:typecheck",
        ["pnpm", "--filter", "@lumoralingo/web", "typecheck"],
        ["web"],
      ),
    );
    add(command("web:lint", ["pnpm", "--filter", "@lumoralingo/web", "lint"], ["web"]));
  }

  if (!hasWebScope && stagedFiles.some((file) => isWebSourceFile(file) || isTokenFile(file))) {
    add(
      command(
        "web:lint-colors",
        ["pnpm", "--filter", "@lumoralingo/web", "run", "lint:colors"],
        ["web"],
      ),
    );
  }

  if (!hasWebScope && stagedFiles.some(isWebSourceFile)) {
    add(
      command(
        "web:lint-asset-url",
        ["pnpm", "--filter", "@lumoralingo/web", "run", "lint:asset-url"],
        ["web"],
      ),
    );
  }

  if (!hasWebScope && stagedFiles.some(isLocalOnlyNetworkContractSourceFile)) {
    add(
      command(
        "web:lint-local-network",
        ["pnpm", "--filter", "@lumoralingo/web", "run", "lint:local-network"],
        ["web", "shared"],
      ),
    );
  }

  if (stagedFiles.some(isTokenFile)) {
    add(command("tokens:validate", ["pnpm", "tokens:validate"], ["tokens"]));
    add(
      command(
        "tokens:test",
        ["pnpm", "--filter", "@lumoralingo/ui-tokens", "test:tokens"],
        ["tokens"],
      ),
    );
    add(command("tokens:check-generated", ["pnpm", "tokens:check-generated"], ["tokens"]));
    add(
      command(
        "tokens:lint-colors",
        ["pnpm", "--filter", "@lumoralingo/ui-tokens", "lint:colors"],
        ["tokens", "web", "mobile"],
      ),
    );
    add(
      command(
        "mobile:lint-styles",
        ["pnpm", "--filter", "@lumoralingo/mobile", "run", "lint:styles"],
        ["mobile", "tokens"],
      ),
    );
  }

  if (stagedFiles.some(isMobileCodeFile)) {
    add(
      command(
        "mobile:typecheck",
        ["pnpm", "--filter", "@lumoralingo/mobile", "typecheck"],
        ["mobile"],
      ),
    );
    add(command("mobile:test", ["pnpm", "--filter", "@lumoralingo/mobile", "test"], ["mobile"]));
    add(command("mobile:lint", ["pnpm", "--filter", "@lumoralingo/mobile", "lint"], ["mobile"]));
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
        ["uv", "run", "pytest", "tests/security/test_route_auth_policy.py", "-q"],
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

  if (stagedFiles.some(isWebE2eScopeFile)) {
    add(
      command(
        "web:test-e2e",
        ["pnpm", "--filter", "@lumoralingo/web", "test:e2e"],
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

  if (stagedFiles.some((file) => file.startsWith("packages/api/"))) {
    add(command("api:test", ["pnpm", "--filter", "@lumoralingo/api", "test"], ["api"]));
    add(
      command(
        "api:typecheck",
        ["pnpm", "--filter", "@lumoralingo/api", "typecheck"],
        ["api"],
      ),
    );
  }

  if (stagedFiles.some((file) => file.startsWith("packages/shared/"))) {
    add(
      command(
        "shared:test",
        ["pnpm", "--filter", "@lumoralingo/shared", "test"],
        ["shared"],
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

  return normalizeFiles([...unstagedFiles, ...untrackedFiles]).filter((file) => {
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
  });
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

export function getSpawnInvocation(command, { platform = process.platform } = {}) {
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

function runCommand(plannedCommand, cwd) {
  const invocation = getSpawnInvocation(plannedCommand.command);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd,
    stdio: "inherit",
  });

  if (result.error) {
    console.error(result.error.message);
    return 1;
  }

  return result.status ?? 1;
}

export function runPreCommitGate({ cwd = process.cwd() } = {}) {
  const repoRoot = getRepoRoot(cwd);
  const stagedFiles = getChangedFiles(
    ["diff", "--cached", "--name-only", "--diff-filter=ACDMRT"],
    repoRoot,
  );
  const deletedFiles = getChangedFiles(
    ["diff", "--cached", "--name-only", "--diff-filter=D"],
    repoRoot,
  );
  const plannedCommands = planPreCommitCommands(stagedFiles, { deletedFiles });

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

  if (relatedUnstagedFiles.length > 0) {
    console.warn(formatBlockingChangesMessage(relatedUnstagedFiles));
  }

  console.log("pre-commit: running local gates for staged changes:");
  for (const plannedCommand of plannedCommands) {
    console.log(`pre-commit: ${plannedCommand.id}: ${plannedCommand.command.join(" ")}`);
    const status = runCommand(plannedCommand, repoRoot);
    if (status !== 0) {
      return status;
    }
  }

  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runPreCommitGate();
}
