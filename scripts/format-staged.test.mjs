import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { formatStaged } from "./format-staged.mjs";

const temporaryRepos = [];

function getRepositoryLocalGitEnvironmentVariables() {
  const result = spawnSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split(/\r?\n/).filter(Boolean);
}

function createIsolatedGitEnvironment(
  environment,
  localVariables = getRepositoryLocalGitEnvironmentVariables(),
) {
  const isolatedEnvironment = { ...environment };
  for (const variable of localVariables) {
    delete isolatedEnvironment[variable];
  }
  return isolatedEnvironment;
}

const gitEnvironment = createIsolatedGitEnvironment(process.env);

function normalizeRepoPath(value) {
  // Git canonicalizes the macOS /var -> /private/var symlink.
  const normalized = realpathSync(value).replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function git(repoRoot, args) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env: gitEnvironment,
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function createRepo() {
  const repoRoot = mkdtempSync(join(tmpdir(), "noquitlingo-format-staged-"));
  temporaryRepos.push(repoRoot);
  git(repoRoot, ["init", "--quiet"]);
  assert.equal(
    normalizeRepoPath(git(repoRoot, ["rev-parse", "--show-toplevel"]).trim()),
    normalizeRepoPath(repoRoot),
    "temporary Git commands must not resolve to the repository running the hook",
  );
  git(repoRoot, ["config", "user.email", "tests@noquitlingo.local"]);
  git(repoRoot, ["config", "user.name", "NoQuitLingo Tests"]);
  writeFileSync(join(repoRoot, ".prettierrc.json"), '{"endOfLine":"lf"}\n');
  return repoRoot;
}

afterEach(() => {
  for (const repoRoot of temporaryRepos.splice(0)) {
    rmSync(repoRoot, { force: true, recursive: true });
  }
});

describe("formatStaged", () => {
  it("removes repository-local Git variables from the temporary repo environment", () => {
    assert.deepEqual(
      createIsolatedGitEnvironment(
        {
          CUSTOM_VALUE: "preserved",
          GIT_DIR: "outer-repo.git",
          GIT_INDEX_FILE: "outer-repo.index",
          GIT_WORK_TREE: "outer-worktree",
        },
        ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"],
      ),
      { CUSTOM_VALUE: "preserved" },
    );
  });

  it("checks the staged blob even when the working tree is formatted", async () => {
    const repoRoot = createRepo();
    const filePath = join(repoRoot, "example.js");
    writeFileSync(filePath, "const answer=42\n");
    git(repoRoot, ["add", "example.js"]);
    writeFileSync(filePath, "const answer = 42;\n");

    const result = await formatStaged({
      mode: "--check",
      repoRoot,
      gitEnvironment,
    });

    assert.deepEqual(result.changed, ["example.js"]);
  });

  it("accepts a formatted staged blob despite unstaged formatting changes", async () => {
    const repoRoot = createRepo();
    const filePath = join(repoRoot, "example.js");
    writeFileSync(filePath, "const answer = 42;\n");
    git(repoRoot, ["add", "example.js"]);
    writeFileSync(filePath, "const answer=42\n");

    const result = await formatStaged({
      mode: "--check",
      repoRoot,
      gitEnvironment,
    });

    assert.deepEqual(result.changed, []);
  });

  it("formats the index while preserving partial working-tree edits", async () => {
    const repoRoot = createRepo();
    const filePath = join(repoRoot, "example.js");
    writeFileSync(filePath, "const answer=42\n");
    git(repoRoot, ["add", "example.js"]);
    writeFileSync(filePath, "const answer=43\n");

    const result = await formatStaged({
      mode: "--write",
      repoRoot,
      gitEnvironment,
    });

    assert.deepEqual(result.partiallyStaged, ["example.js"]);
    assert.equal(
      git(repoRoot, ["show", ":example.js"]),
      "const answer = 42;\n",
    );
    assert.equal(readFileSync(filePath, "utf8"), "const answer=43\n");
  });
});
