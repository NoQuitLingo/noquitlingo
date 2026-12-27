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

  it("keeps static, copy and related checks for ordinary Web code", () => {
    const plan = planPreCommitCommands([
      "apps/web/src/components/layout/AppTopNav.tsx",
    ]);
    assert.deepEqual(ids(plan), [
      "format:staged",
      "web:lint-staged",
      "web:typecheck",
      "web:test-related",
      "web:test-ui-related",
      "web:lint-colors",
      "web:lint-asset-url",
      "web:lint-local-network",
      "i18n:product-copy",
    ]);
    assert.ok(
      plan
        .find((c) => c.id === "i18n:product-copy")
        .command.includes("--staged"),
    );
  });

  it("uses the package's bounded Jest runner and both related graphs for Mobile source", () => {
    const commands = planPreCommitCommands([
      "apps/mobile/app/(tabs)/index.tsx",
    ]);
    assert.deepEqual(ids(commands), [
      "format:staged",
      "mobile:typecheck",
      "mobile:test-related",
      "mobile:test-jest-related",
      "mobile:lint",
      "i18n:product-copy",
    ]);
    assert.deepEqual(
      commands.find((c) => c.id === "mobile:test-jest-related").command,
      [
        "pnpm",
        "--filter",
        "@noquitlingo/mobile",
        "run",
        "test:jest",
        "--findRelatedTests",
        "app/(tabs)/index.tsx",
        "--passWithNoTests",
      ],
    );
  });

  it("checks the committed extension pin for language package changes, not tests alone", () => {
    for (const file of [
      "LICENSE",
      "packages/language-core/README.md",
      "packages/language-core/src/index.ts",
      "packages/language-core/fixtures/cases.json",
      "scripts/generate-language-core.py",
      "app/language_core/_generated.py",
    ]) {
      const plan = planPreCommitCommands([file], { deletedFiles: [file] });
      assert.deepEqual(
        plan.find((gate) => gate.id === "language-core:extension")?.command,
        ["pnpm", "language:check-extension"],
      );
    }
    assert.ok(
      !ids(
        planPreCommitCommands(["packages/language-core/test/example.test.mjs"]),
      ).includes("language-core:extension"),
    );
  });

  it("validates token artifacts without running all frontend tests", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/ui-tokens/tokens/semantic/color.json",
        ]),
      ),
      [
        "format:staged",
        "web:typecheck",
        "mobile:typecheck",
        "tokens:validate",
        "tokens:check-generated",
      ],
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

  it("keeps endpoint audits and only explicitly scoped browser checks", () => {
    const specs = ids(
      planPreCommitCommands([
        "apps/web/src/api/reading.ts",
        "apps/web/e2e/critical-auth.spec.ts",
        "apps/web/e2e-pwa/offline.spec.ts",
      ]),
    );
    assert.ok(specs.includes("security:frontend-endpoint-audit"));
    assert.ok(specs.includes("web:test-related"));
    assert.ok(specs.includes("web:test-e2e-related"));
    assert.ok(specs.includes("web:pwa-build"));
    assert.ok(specs.includes("web:test-e2e-pwa-related"));
    assert.ok(!specs.includes("web:test-e2e"));
    assert.ok(
      ids(
        planPreCommitCommands(["apps/web/src/context/GlobalContext.tsx"]),
      ).includes("web:test-e2e-bootstrap"),
    );
  });

  it("typechecks scoped Desktop changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/desktop/src/main/index.ts"])),
      ["format:staged", "i18n:product-copy", "desktop:typecheck"],
    );
  });

  it("checks plain catalog changes without typechecking unrelated clients, and composes with Mobile changes", () => {
    const catalog = [
      "packages/i18n/src/locales/en-US/auth.json",
      "packages/i18n/src/generated/message-keys.ts",
    ];
    assert.deepEqual(ids(planPreCommitCommands(catalog)), [
      "format:staged",
      "i18n:catalogs-staged",
    ]);
    const mixed = ids(
      planPreCommitCommands([
        ...catalog,
        "apps/mobile/src/features/settings/DeleteOnlineAccount.tsx",
      ]),
    );
    assert.ok(
      mixed.includes("i18n:catalogs-staged") &&
        mixed.includes("i18n:product-copy") &&
        mixed.includes("mobile:test-jest-related"),
    );
    assert.ok(!mixed.includes("web:typecheck"));
    const breaking = ids(
      planPreCommitCommands(catalog, { catalogContractChanged: true }),
    );
    for (const client of ["web", "mobile", "desktop"])
      assert.ok(breaking.includes(client + ":typecheck"));
    const withShared = ids(
      planPreCommitCommands([
        ...catalog,
        "packages/shared/src/hooks/useFoo.ts",
      ]),
    );
    assert.ok(
      withShared.includes("shared:test-related") &&
        withShared.includes("web:typecheck") &&
        withShared.includes("web:test-e2e-bootstrap"),
    );
  });

  it("does not narrow the product guard when its own rules change", () => {
    const checks = planPreCommitCommands([
      "packages/i18n/scripts/check-product-copy.mjs",
    ]);
    assert.deepEqual(checks.find((c) => c.id === "i18n:product-copy").command, [
      "node",
      "packages/i18n/scripts/check-product-copy.mjs",
    ]);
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

  it("does not schedule whole-client, combined, browser, or backend suites on broad changes", () => {
    const removed = "apps/web/src/utils/removed.ts";
    const checks = planPreCommitCommands(
      [
        "package.json",
        "packages/api/src/endpoints/preferences.ts",
        "apps/mobile/vitest.config.ts",
        "apps/web/playwright.config.ts",
        "app/api/routers/admin.py",
        removed,
      ],
      { deletedFiles: [removed] },
    );
    const planned = ids(checks);
    assert.ok(
      planned.includes("web:typecheck") &&
        planned.includes("mobile:typecheck") &&
        planned.includes("api:test-related"),
    );
    assert.ok(
      planned.includes("backend:route-auth-policy") &&
        planned.includes("backend:route-auth-audit"),
    );
    for (const c of checks) {
      assert.doesNotMatch(c.id, /:full-gate$/);
      assert.ok(
        !c.command.includes("test:ci") && !c.command.includes("test:e2e"),
      );
      assert.ok(!c.command.includes(removed));
      if (c.command.includes("pytest"))
        assert.ok(
          c.command.includes("tests/security/test_route_auth_policy.py"),
        );
    }
    assert.deepEqual(
      ids(planPreCommitCommands([removed], { deletedFiles: [removed] })),
      ["web:typecheck"],
    );
  });

  it("executes changed tests directly in their owning runner when there are no source changes", () => {
    const routes = [
      [
        "apps/web/src/unit.test.ts",
        "web:test-related",
        "run",
        "src/unit.test.ts",
      ],
      [
        "apps/web/src/View.behavior.test.tsx",
        "web:test-ui-related",
        "run",
        "src/View.behavior.test.tsx",
      ],
      [
        "apps/web/scripts/vite-watch.test.mjs",
        "web:test-related",
        "run",
        "scripts/vite-watch.test.mjs",
      ],
      [
        "apps/mobile/scripts/metro-config.test.mjs",
        "mobile:test-related",
        "run",
        "scripts/metro-config.test.mjs",
      ],
      [
        "apps/mobile/src/View.jest.test.tsx",
        "mobile:test-jest-related",
        "--runTestsByPath",
        "src/View.jest.test.tsx",
      ],
      [
        "packages/shared/src/unit.test.ts",
        "shared:test-related",
        "run",
        "src/unit.test.ts",
      ],
    ];
    for (const [file, id, mode, target] of routes) {
      const c = planPreCommitCommands([file]).find((c) => c.id === id);
      assert.ok(c.command.includes(mode) && c.command.includes(target), file);
      assert.ok(
        !c.command.includes("--passWithNoTests") &&
          !c.command.includes("related"),
        file,
      );
    }
  });

  it("does not launch a browser for a change to a shared hook test alone", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/shared/src/hooks/useNavigationReadModel.test.tsx",
        ]),
      ),
      ["format:staged", "shared:test-related"],
    );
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
      "@noquitlingo/web",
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
      ["apps/web/src/Other.tsx", "packages/api/src/schema.ts"],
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
      getSpawnInvocation(["pnpm", "--filter", "@noquitlingo/web", "test"], {
        platform: "win32",
      }),
      {
        command: "cmd.exe",
        args: ["/d", "/s", "/c", "pnpm --filter @noquitlingo/web test"],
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
    const directory = mkdtempSync(join(tmpdir(), "noquitlingo-pre-commit-"));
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
    const directory = mkdtempSync(join(tmpdir(), "noquitlingo-pre-commit-"));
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
