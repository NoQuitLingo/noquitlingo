import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const HOOKS_PATH = "scripts/git-hooks";
export const PRE_COMMIT_HOOK = "scripts/git-hooks/pre-commit";

function runGit(args) {
  const result = spawnSync("git", args, { stdio: "inherit" });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed`);
  }
}

export function installGitHooks({
  runGit: git = runGit,
  chmod = chmodSync,
  log = console.log,
} = {}) {
  git(["config", "core.hooksPath", HOOKS_PATH]);
  chmod(PRE_COMMIT_HOOK, 0o755);
  log(`Git hooks installed from ${HOOKS_PATH}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  installGitHooks();
}
