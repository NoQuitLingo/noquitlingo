import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  formatBlockingChangesMessage,
  getRelatedUnstagedChangesForStagedFiles,
  getSpawnInvocation,
  normalizeGitPath,
  planPreCommitCommands,
  runLoggedCommand,
  runPlannedCommands,
} from "./pre-commit-gate.mjs";

const ids = (commands) => commands.map((command) => command.id);

describe("pre-commit gate planner", () => {
  it("normalizes Windows path separators before matching", () => {
    assert.equal(
      normalizeGitPath("apps\\web\\src\\App.tsx"),
      "apps/web/src/App.tsx",
    );
  });

  it("plans staged Web checks and related tests for an ordinary Web source change", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands(["apps/web/src/components/layout/AppTopNav.tsx"]),
      ),
      [
        "format:staged",
        "web:lint-staged",
        "web:typecheck",
        "web:test-related",
        "web:test-ui-related",
        "web:lint-colors",
        "web:lint-asset-url",
        "web:lint-local-network",
        "i18n:lint",
      ],
    );
  });

  it("plans both Mobile test runners for an ordinary Mobile source change", () => {
    const commands = planPreCommitCommands([
      "apps/mobile/app/(tabs)/index.tsx",
    ]);
    assert.deepEqual(ids(commands), [
      "format:staged",
      "mobile:typecheck",
      "mobile:test-related",
      "mobile:test-jest-related",
      "mobile:lint",
      "i18n:lint",
    ]);
    const jestCommand = commands.find(
      (plannedCommand) => plannedCommand.id === "mobile:test-jest-related",
    );
    assert.ok(jestCommand.command.includes("--maxWorkers=50%"));
    assert.ok(jestCommand.command.includes("--workerThreads"));
  });

  it("uses the full frontend gate for shared token sources", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/ui-tokens/tokens/semantic/color.json",
        ]),
      ),
      ["format:staged", "frontend:full-gate"],
    );
  });

  it("plans Ruff format and lint checks with staged Python files", () => {
    assert.deepEqual(planPreCommitCommands(["app/services/foo.py"]), [
      {
        id: "python:ruff-format",
        command: [
          "uv",
          "run",
          "ruff",
          "format",
          "--check",
          "app/services/foo.py",
        ],
        scopes: ["python"],
      },
      {
        id: "python:ruff",
        command: ["uv", "run", "ruff", "check", "app/services/foo.py"],
        scopes: ["python"],
      },
    ]);
  });

  it("does not pass deleted Python files to ruff", () => {
    assert.deepEqual(
      planPreCommitCommands(["app/services/foo.py", "scripts/removed.py"], {
        deletedFiles: ["scripts/removed.py"],
      }),
      [
        {
          id: "python:ruff-format",
          command: [
            "uv",
            "run",
            "ruff",
            "format",
            "--check",
            "app/services/foo.py",
          ],
          scopes: ["python"],
        },
        {
          id: "python:ruff",
          command: ["uv", "run", "ruff", "check", "app/services/foo.py"],
          scopes: ["python"],
        },
      ],
    );
  });

  it("does not plan ruff when every staged Python file is deleted", () => {
    assert.deepEqual(
      planPreCommitCommands(["scripts/removed.py"], {
        deletedFiles: ["scripts/removed.py"],
      }),
      [],
    );
  });

  it("plans backend route security checks for router and auth changes", () => {
    assert.deepEqual(ids(planPreCommitCommands(["app/api/routers/admin.py"])), [
      "python:ruff-format",
      "python:ruff",
      "backend:route-auth-policy",
      "backend:route-auth-audit",
    ]);
  });

  it("plans frontend endpoint audit for client endpoint changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/api/client.ts"])),
      [
        "format:staged",
        "web:lint-staged",
        "web:typecheck",
        "web:test-related",
        "web:test-ui-related",
        "web:lint-colors",
        "web:lint-asset-url",
        "web:lint-local-network",
        "i18n:lint",
        "security:frontend-endpoint-audit",
      ],
    );
  });

  it("plans Web E2E only for browser-flow-sensitive Web changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/api/reading.ts"])),
      [
        "format:staged",
        "web:lint-staged",
        "web:typecheck",
        "web:test-related",
        "web:test-ui-related",
        "web:lint-colors",
        "web:lint-asset-url",
        "web:lint-local-network",
        "i18n:lint",
        "security:frontend-endpoint-audit",
        "web:test-e2e",
      ],
    );
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/e2e/critical-auth.spec.ts"])),
      ["format:staged", "web:lint-staged", "web:test-e2e-related"],
    );
    assert.deepEqual(
      ids(
        planPreCommitCommands(["apps/web/src/components/layout/AppTopNav.tsx"]),
      ),
      [
        "format:staged",
        "web:lint-staged",
        "web:typecheck",
        "web:test-related",
        "web:test-ui-related",
        "web:lint-colors",
        "web:lint-asset-url",
        "web:lint-local-network",
        "i18n:lint",
      ],
    );
  });

  it("plans Web bootstrap E2E for app bootstrap and shared preference changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/context/GlobalContext.tsx"])),
      ["format:staged", "web:full-gate", "web:test-e2e-bootstrap"],
    );
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/shared/src/hooks/useSyncedPreferences.ts",
          "packages/api/src/endpoints/preferences.ts",
        ]),
      ),
      ["format:staged", "frontend:full-gate", "web:test-e2e-bootstrap"],
    );
  });

  it("plans Desktop typecheck and static security guardrails for Desktop source changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/desktop/src/main/index.ts"])),
      [
        "format:staged",
        "i18n:lint",
        "desktop:typecheck",
        "desktop:file-system-ipc",
        "desktop:renderer-polish",
        "desktop:ipc-security",
      ],
    );
  });

  it("uses the full frontend gate for i18n runtime and catalog changes", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands(["packages/i18n/src/locales/en-US/common.json"]),
      ),
      ["format:staged", "frontend:full-gate"],
    );
  });

  it("plans package-level tests for API and shared package changes", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/api/src/index.ts",
          "packages/shared/src/hooks/useFoo.ts",
        ]),
      ),
      ["format:staged", "frontend:full-gate", "web:test-e2e-bootstrap"],
    );
  });

  it("plans hook self-tests for hook implementation changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["scripts/git-hooks/pre-commit"])),
      ["hooks:test"],
    );
    assert.deepEqual(
      ids(planPreCommitCommands(["scripts/format-staged.test.mjs"])),
      ["format:staged", "hooks:test"],
    );
  });

  it("checks formatting for docs-only changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["docs/notes.md", "README.md"])),
      ["format:staged"],
    );
  });

  it("checks staged Runtime versions before other commit checks", async () => {
    const commands = planPreCommitCommands([
      "deploy/self-host/.env.example",
      "README.md",
    ]);
    const started = [];
    await runPlannedCommands(commands, (plannedCommand) => {
      started.push(plannedCommand.id);
      return { status: 1 };
    });

    assert.deepEqual(started, ["runtime:version"]);
  });

  it("falls back to the full frontend gate for root JavaScript config", () => {
    assert.deepEqual(ids(planPreCommitCommands(["package.json"])), [
      "format:staged",
      "frontend:full-gate",
      "web:test-e2e-bootstrap",
    ]);
  });

  it("falls back to a package full gate for Mobile test infrastructure", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/mobile/vitest.config.ts"])),
      ["format:staged", "mobile:full-gate"],
    );
  });

  it("falls back to a package full gate when a Web source file is deleted", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands(["apps/web/src/utils/removed.ts"], {
          deletedFiles: ["apps/web/src/utils/removed.ts"],
        }),
      ),
      ["web:full-gate"],
    );
  });

  it("routes Web node and behavior tests to their matching Vitest projects", () => {
    const nodeCommands = ids(
      planPreCommitCommands(["apps/web/src/utils/example.test.ts"]),
    );
    const behaviorCommands = ids(
      planPreCommitCommands(["apps/web/src/views/Example.behavior.test.tsx"]),
    );

    assert.equal(nodeCommands.includes("web:test-related"), true);
    assert.equal(nodeCommands.includes("web:test-ui-related"), false);
    assert.equal(behaviorCommands.includes("web:test-related"), false);
    assert.equal(behaviorCommands.includes("web:test-ui-related"), true);
  });

  it("routes Mobile Vitest and Jest tests to their matching runners", () => {
    const vitestCommands = ids(
      planPreCommitCommands(["apps/mobile/src/utils/example.test.ts"]),
    );
    const jestCommands = ids(
      planPreCommitCommands(["apps/mobile/src/utils/example.jest.test.ts"]),
    );

    assert.equal(vitestCommands.includes("mobile:test-related"), true);
    assert.equal(vitestCommands.includes("mobile:test-jest-related"), false);
    assert.equal(jestCommands.includes("mobile:test-related"), false);
    assert.equal(jestCommands.includes("mobile:test-jest-related"), true);
  });

  it("passes package-relative paths to related test commands", () => {
    const commands = planPreCommitCommands([
      "apps/web/src/components/layout/AppTopNav.tsx",
    ]);
    const related = commands.find(
      (plannedCommand) => plannedCommand.id === "web:test-related",
    );

    assert.deepEqual(related.command, [
      "pnpm",
      "--filter",
      "@lumoralingo/web",
      "exec",
      "vitest",
      "related",
      "src/components/layout/AppTopNav.tsx",
      "--run",
      "--passWithNoTests",
    ]);
  });

  it("reports unstaged or untracked files only for triggered scopes", () => {
    assert.deepEqual(
      getRelatedUnstagedChangesForStagedFiles({
        stagedFiles: ["apps/web/src/App.tsx"],
        unstagedFiles: ["apps/mobile/src/App.tsx", "apps/web/src/Other.tsx"],
        untrackedFiles: ["packages/api/src/schema.ts", "notes.txt"],
      }),
      [
        "apps/mobile/src/App.tsx",
        "apps/web/src/Other.tsx",
        "packages/api/src/schema.ts",
      ],
    );
  });

  it("formats related unstaged changes as a warning", () => {
    const message = formatBlockingChangesMessage([
      "apps/web/src/components/layout/AppTopNav.tsx",
    ]);

    assert.match(message, /warning/i);
    assert.match(
      message,
      /unstaged or untracked files in triggered pre-commit scopes/i,
    );
    assert.match(message, /apps\/web\/src\/components\/layout\/AppTopNav\.tsx/);
    assert.match(message, /may include changes outside this commit/i);
  });

  it("wraps Windows package-manager commands through cmd.exe", () => {
    assert.deepEqual(
      getSpawnInvocation(["pnpm", "--filter", "@lumoralingo/web", "test"], {
        platform: "win32",
      }),
      {
        command: "cmd.exe",
        args: ["/d", "/s", "/c", "pnpm --filter @lumoralingo/web test"],
      },
    );
  });

  it("runs test and static checks in two bounded lanes after formatting", async () => {
    const started = [];
    let releaseLanes;
    const lanesReleased = new Promise((resolve) => {
      releaseLanes = resolve;
    });
    const commands = [
      { id: "format:staged" },
      { id: "mobile:typecheck" },
      { id: "mobile:test-related" },
      { id: "i18n:lint" },
      { id: "web:test-e2e-bootstrap" },
    ];

    const execution = runPlannedCommands(commands, async (plannedCommand) => {
      started.push(plannedCommand.id);
      if (
        plannedCommand.id === "mobile:typecheck" ||
        plannedCommand.id === "mobile:test-related"
      ) {
        await lanesReleased;
      }
      return { status: 0 };
    });

    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(started, [
      "format:staged",
      "mobile:typecheck",
      "mobile:test-related",
    ]);

    releaseLanes();
    const results = await execution;
    assert.deepEqual(
      results.map(({ plannedCommand }) => plannedCommand.id),
      commands.map(({ id }) => id),
    );
    assert.equal(
      results.every(({ result }) => result.status === 0),
      true,
    );
  });

  it("captures command stdout and stderr in the hook log", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lumora-pre-commit-"));
    const logPath = join(directory, "pre-commit.log");
    const logFd = openSync(logPath, "a");

    try {
      const result = await runLoggedCommand(
        {
          id: "fixture:success",
          command: [
            process.execPath,
            "-e",
            "console.log('fixture stdout'); console.error('fixture stderr')",
          ],
        },
        process.cwd(),
        { logFd },
      );

      assert.equal(result.status, 0);
    } finally {
      closeSync(logFd);
    }

    const log = readFileSync(logPath, "utf8");
    assert.match(log, /fixture stdout/);
    assert.match(log, /fixture stderr/);
    assert.match(log, /result: PASS/);
    rmSync(directory, { force: true, recursive: true });
  });

  it("preserves a failed command exit code in the hook log", async () => {
    const directory = mkdtempSync(join(tmpdir(), "lumora-pre-commit-"));
    const logPath = join(directory, "pre-commit.log");
    const logFd = openSync(logPath, "a");
    let result;

    try {
      result = await runLoggedCommand(
        {
          id: "fixture:failure",
          command: [
            process.execPath,
            "-e",
            "console.error('fixture failed'); process.exit(7)",
          ],
        },
        process.cwd(),
        { logFd },
      );
    } finally {
      closeSync(logFd);
    }

    const log = readFileSync(logPath, "utf8");
    assert.equal(result.status, 7);
    assert.match(log, /fixture failed/);
    assert.match(log, /result: FAIL/);
    assert.match(log, /exit_code: 7/);
    rmSync(directory, { force: true, recursive: true });
  });
});
