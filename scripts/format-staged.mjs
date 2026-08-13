import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] ?? "--check";

if (mode !== "--check" && mode !== "--write") {
  console.error("Usage: node scripts/format-staged.mjs [--check|--write]");
  process.exit(2);
}

const stagedResult = spawnSync(
  "git",
  ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
  {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  },
);

if (stagedResult.status !== 0) {
  process.stderr.write(stagedResult.stderr ?? "Unable to list staged files.\n");
  process.exit(stagedResult.status ?? 1);
}

const stagedFiles = stagedResult.stdout
  .split("\0")
  .filter(Boolean)
  .filter((filePath) => {
    const absolutePath = resolve(repoRoot, filePath);
    return existsSync(absolutePath) && statSync(absolutePath).isFile();
  });

if (stagedFiles.length === 0) {
  console.log("Prettier: no staged files to check.");
  process.exit(0);
}

const prettierBin = resolve(repoRoot, "node_modules/prettier/bin/prettier.cjs");
if (!existsSync(prettierBin)) {
  console.error("Prettier is not installed. Run pnpm install first.");
  process.exit(1);
}

const prettierResult = spawnSync(
  process.execPath,
  [
    prettierBin,
    mode,
    "--ignore-unknown",
    "--cache",
    "--cache-strategy",
    "content",
    "--cache-location",
    "node_modules/.cache/prettier/staged",
    "--",
    ...stagedFiles,
  ],
  {
    cwd: repoRoot,
    stdio: "inherit",
    windowsHide: true,
  },
);

process.exit(prettierResult.status ?? 1);
