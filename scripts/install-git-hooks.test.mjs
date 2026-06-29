import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { installGitHooks } from "./install-git-hooks.mjs";

describe("installGitHooks", () => {
  it("configures the repo hook path and marks pre-commit executable", () => {
    const calls = [];

    installGitHooks({
      runGit: (args) => calls.push(["git", args]),
      chmod: (path, mode) => calls.push(["chmod", path, mode]),
      log: (message) => calls.push(["log", message]),
    });

    assert.deepEqual(calls, [
      ["git", ["config", "core.hooksPath", "scripts/git-hooks"]],
      ["chmod", "scripts/git-hooks/pre-commit", 0o755],
      ["log", "Git hooks installed from scripts/git-hooks."],
    ]);
  });
});
