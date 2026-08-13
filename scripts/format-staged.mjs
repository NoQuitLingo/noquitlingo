import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as prettier from "prettier";

const scriptPath = fileURLToPath(import.meta.url);
const defaultRepoRoot = resolve(dirname(scriptPath), "..");

function runGit(args, { repoRoot, encoding = "utf8", input } = {}) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding,
    input,
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${String(result.stderr ?? "").trim()}`,
    );
  }

  return result.stdout;
}

function listStagedFiles(repoRoot) {
  return runGit(
    ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
    { repoRoot },
  )
    .split("\0")
    .filter(Boolean);
}

function readStagedFile(repoRoot, filePath) {
  return runGit(["show", `:${filePath}`], { repoRoot });
}

function hasUnstagedChanges(repoRoot, filePath) {
  const result = spawnSync("git", ["diff", "--quiet", "--", filePath], {
    cwd: repoRoot,
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`Unable to inspect unstaged changes for ${filePath}.`);
  }
  return result.status === 1;
}

function updateStagedFile(repoRoot, filePath, contents) {
  const stagedEntry = runGit(["ls-files", "--stage", "--", filePath], {
    repoRoot,
  }).trim();
  const match = /^(\d+) [0-9a-f]+ 0\t/.exec(stagedEntry);
  if (match === null) {
    throw new Error(`Unable to resolve the staged mode for ${filePath}.`);
  }

  const objectId = runGit(["hash-object", "-w", "--stdin"], {
    repoRoot,
    input: contents,
  }).trim();
  runGit(["update-index", "--cacheinfo", match[1], objectId, filePath], {
    repoRoot,
  });
}

async function formatStagedFile(repoRoot, filePath) {
  const absolutePath = resolve(repoRoot, filePath);
  const fileInfo = await prettier.getFileInfo(absolutePath, {
    ignorePath: resolve(repoRoot, ".prettierignore"),
  });
  if (fileInfo.ignored || fileInfo.inferredParser === null) {
    return null;
  }

  const stagedContents = readStagedFile(repoRoot, filePath);
  const config = (await prettier.resolveConfig(absolutePath)) ?? {};
  const formattedContents = await prettier.format(stagedContents, {
    ...config,
    filepath: absolutePath,
  });

  return { stagedContents, formattedContents };
}

export async function formatStaged({
  mode = "--check",
  repoRoot = defaultRepoRoot,
} = {}) {
  if (mode !== "--check" && mode !== "--write") {
    throw new Error("Usage: node scripts/format-staged.mjs [--check|--write]");
  }

  const stagedFiles = listStagedFiles(repoRoot);
  if (stagedFiles.length === 0) {
    return { checked: 0, changed: [], partiallyStaged: [] };
  }

  const changed = [];
  const partiallyStaged = [];
  let checked = 0;

  for (const filePath of stagedFiles) {
    const result = await formatStagedFile(repoRoot, filePath);
    if (result === null) {
      continue;
    }

    checked += 1;
    if (result.stagedContents === result.formattedContents) {
      continue;
    }

    changed.push(filePath);
    if (mode === "--write") {
      const preserveWorkingTree = hasUnstagedChanges(repoRoot, filePath);
      updateStagedFile(repoRoot, filePath, result.formattedContents);
      if (preserveWorkingTree) {
        partiallyStaged.push(filePath);
      } else {
        writeFileSync(
          resolve(repoRoot, filePath),
          result.formattedContents,
          "utf8",
        );
      }
    }
  }

  return { checked, changed, partiallyStaged };
}

async function main() {
  const mode = process.argv[2] ?? "--check";
  if (!existsSync(resolve(defaultRepoRoot, "node_modules/prettier"))) {
    throw new Error("Prettier is not installed. Run pnpm install first.");
  }

  const result = await formatStaged({ mode });
  if (result.checked === 0) {
    console.log("Prettier: no supported staged files to check.");
    return;
  }

  if (mode === "--check" && result.changed.length > 0) {
    console.error("Prettier found unformatted content in the Git index:");
    for (const filePath of result.changed) {
      console.error(`  - ${filePath}`);
    }
    console.error(
      "Run `pnpm format:staged`, review the result, then commit again.",
    );
    process.exitCode = 1;
    return;
  }

  if (mode === "--write") {
    console.log(`Prettier formatted ${result.changed.length} staged file(s).`);
    if (result.partiallyStaged.length > 0) {
      console.log(
        "Preserved unstaged working-tree edits for partially staged files:",
      );
      for (const filePath of result.partiallyStaged) {
        console.log(`  - ${filePath}`);
      }
    }
    return;
  }

  console.log(`Prettier checked ${result.checked} staged file(s).`);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
