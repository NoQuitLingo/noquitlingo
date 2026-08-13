import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { formatStaged } from "./format-staged.mjs";

const temporaryRepos = [];

function git(repoRoot, args) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function createRepo() {
  const repoRoot = mkdtempSync(join(tmpdir(), "lumora-format-staged-"));
  temporaryRepos.push(repoRoot);
  git(repoRoot, ["init", "--quiet"]);
  git(repoRoot, ["config", "user.email", "tests@lumoralingo.local"]);
  git(repoRoot, ["config", "user.name", "Lumora Tests"]);
  writeFileSync(join(repoRoot, ".prettierrc.json"), '{"endOfLine":"lf"}\n');
  return repoRoot;
}

afterEach(() => {
  for (const repoRoot of temporaryRepos.splice(0)) {
    rmSync(repoRoot, { force: true, recursive: true });
  }
});

describe("formatStaged", () => {
  it("checks the staged blob even when the working tree is formatted", async () => {
    const repoRoot = createRepo();
    const filePath = join(repoRoot, "example.js");
    writeFileSync(filePath, "const answer=42\n");
    git(repoRoot, ["add", "example.js"]);
    writeFileSync(filePath, "const answer = 42;\n");

    const result = await formatStaged({ mode: "--check", repoRoot });

    assert.deepEqual(result.changed, ["example.js"]);
  });

  it("accepts a formatted staged blob despite unstaged formatting changes", async () => {
    const repoRoot = createRepo();
    const filePath = join(repoRoot, "example.js");
    writeFileSync(filePath, "const answer = 42;\n");
    git(repoRoot, ["add", "example.js"]);
    writeFileSync(filePath, "const answer=42\n");

    const result = await formatStaged({ mode: "--check", repoRoot });

    assert.deepEqual(result.changed, []);
  });

  it("formats the index while preserving partial working-tree edits", async () => {
    const repoRoot = createRepo();
    const filePath = join(repoRoot, "example.js");
    writeFileSync(filePath, "const answer=42\n");
    git(repoRoot, ["add", "example.js"]);
    writeFileSync(filePath, "const answer=43\n");

    const result = await formatStaged({ mode: "--write", repoRoot });

    assert.deepEqual(result.partiallyStaged, ["example.js"]);
    assert.equal(
      git(repoRoot, ["show", ":example.js"]),
      "const answer = 42;\n",
    );
    assert.equal(readFileSync(filePath, "utf8"), "const answer=43\n");
  });
});
