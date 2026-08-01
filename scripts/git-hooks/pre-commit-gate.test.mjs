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
} from "./pre-commit-gate.mjs";

const ids = (commands) => commands.map((command) => command.id);

describe("pre-commit gate planner", () => {
  it("normalizes Windows path separators before matching", () => {
    assert.equal(normalizeGitPath("apps\\web\\src\\App.tsx"), "apps/web/src/App.tsx");
  });

  it("plans Web tests plus Web static guardrails for Web source changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/components/layout/AppTopNav.tsx"])),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
      ],
    );
  });

  it("plans Mobile static guardrails for Mobile source changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/mobile/app/(tabs)/index.tsx"])),
      ["mobile:typecheck", "mobile:test", "mobile:lint"],
    );
  });

  it("plans token validation, token tests, generated freshness, and color guardrails for token sources", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/ui-tokens/tokens/semantic/color.json",
        ]),
      ),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "tokens:validate",
        "tokens:test",
        "tokens:check-generated",
        "tokens:lint-colors",
        "mobile:lint-styles",
      ],
    );
  });

  it("plans Python ruff with staged Python files", () => {
    assert.deepEqual(planPreCommitCommands(["app/services/foo.py"]), [
      {
        id: "python:ruff",
        command: ["uv", "run", "ruff", "check", "app/services/foo.py"],
        scopes: ["python"],
      },
    ]);
  });

  it("does not pass deleted Python files to ruff", () => {
    assert.deepEqual(
      planPreCommitCommands(
        ["app/services/foo.py", "scripts/removed.py"],
        { deletedFiles: ["scripts/removed.py"] },
      ),
      [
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
    assert.deepEqual(
      ids(planPreCommitCommands(["app/api/routers/admin.py"])),
      [
        "python:ruff",
        "backend:route-auth-policy",
        "backend:route-auth-audit",
      ],
    );
  });

  it("plans frontend endpoint audit for client endpoint changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/api/client.ts"])),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "security:frontend-endpoint-audit",
      ],
    );
  });

  it("plans Web E2E only for browser-flow-sensitive Web changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/api/reading.ts"])),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "security:frontend-endpoint-audit",
        "web:test-e2e",
      ],
    );
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/e2e/smoke.spec.ts"])),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "web:test-e2e",
      ],
    );
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/components/layout/AppTopNav.tsx"])),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
      ],
    );
  });

  it("plans Web bootstrap E2E for app bootstrap and shared preference changes", () => {
    assert.deepEqual(
      ids(planPreCommitCommands(["apps/web/src/context/GlobalContext.tsx"])),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "web:test-e2e-bootstrap",
      ],
    );
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/shared/src/hooks/useSyncedPreferences.ts",
          "packages/api/src/endpoints/preferences.ts",
        ]),
      ),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "web:test-e2e-bootstrap",
        "api:test",
        "api:typecheck",
        "shared:test",
      ],
    );
  });

  it("plans Desktop typecheck and static security guardrails for Desktop source changes", () => {
    assert.deepEqual(ids(planPreCommitCommands(["apps/desktop/src/main/index.ts"])), [
      "desktop:typecheck",
      "desktop:file-system-ipc",
      "desktop:renderer-polish",
      "desktop:ipc-security",
    ]);
  });

  it("plans package-level tests for API and shared package changes", () => {
    assert.deepEqual(
      ids(
        planPreCommitCommands([
          "packages/api/src/index.ts",
          "packages/shared/src/hooks/useFoo.ts",
        ]),
      ),
      [
        "web:test",
        "web:test-ui",
        "web:typecheck",
        "web:lint",
        "web:test-e2e-bootstrap",
        "api:test",
        "api:typecheck",
        "shared:test",
      ],
    );
  });

  it("plans hook self-tests for hook implementation changes", () => {
    assert.deepEqual(ids(planPreCommitCommands(["scripts/git-hooks/pre-commit"])), [
      "hooks:test",
    ]);
  });

  it("does not plan commands for docs-only changes", () => {
    assert.deepEqual(planPreCommitCommands(["docs/notes.md", "README.md"]), []);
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
    assert.match(message, /unstaged or untracked files in triggered pre-commit scopes/i);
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
        args: [
          "/d",
          "/s",
          "/c",
          "pnpm --filter @lumoralingo/web test",
        ],
      },
    );
  });

  it("captures command stdout and stderr in the hook log", () => {
    const directory = mkdtempSync(join(tmpdir(), "lumora-pre-commit-"));
    const logPath = join(directory, "pre-commit.log");
    const logFd = openSync(logPath, "a");

    try {
      const result = runLoggedCommand(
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

  it("preserves a failed command exit code in the hook log", () => {
    const directory = mkdtempSync(join(tmpdir(), "lumora-pre-commit-"));
    const logPath = join(directory, "pre-commit.log");
    const logFd = openSync(logPath, "a");
    let result;

    try {
      result = runLoggedCommand(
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
