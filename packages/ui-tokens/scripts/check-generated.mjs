import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

import {
  buildGeneratedFiles,
  loadTokenModel,
  PACKAGE_ROOT,
  validateTokenRoot,
  writeGeneratedFiles,
} from "./token-utils.mjs";

await validateTokenRoot(PACKAGE_ROOT);
const model = await loadTokenModel(PACKAGE_ROOT);
const expectedFiles = buildGeneratedFiles(model);
const tempRoot = await mkdtemp(
  join(tmpdir(), "lumoralingo-ui-tokens-generated-"),
);

try {
  await writeGeneratedFiles(model, tempRoot);
  const stale = [];
  for (const relativePath of expectedFiles.keys()) {
    const generatedPath = join(PACKAGE_ROOT, "generated", relativePath);
    const tempPath = join(tempRoot, relativePath);
    if (!existsSync(generatedPath)) {
      stale.push(`${relativePath} (missing)`);
      continue;
    }
    const [current, expected] = await Promise.all([
      readFile(generatedPath, "utf8"),
      readFile(tempPath, "utf8"),
    ]);
    if (current !== expected) stale.push(relativePath);
  }

  const generatedRoot = join(PACKAGE_ROOT, "generated");
  const existingFiles = existsSync(generatedRoot)
    ? await collectFiles(generatedRoot)
    : [];
  const expectedFileSet = new Set(expectedFiles.keys());
  for (const filePath of existingFiles) {
    const relativePath = relative(generatedRoot, filePath).split(sep).join("/");
    if (!expectedFileSet.has(relativePath))
      stale.push(`${relativePath} (obsolete)`);
  }

  if (stale.length > 0) {
    console.error(
      `Generated token files are stale:\n${stale.map((file) => `- ${file}`).join("\n")}`,
    );
    console.error("Run: pnpm --filter @noquitlingo/ui-tokens tokens:build");
    process.exitCode = 1;
  } else {
    console.log("ui-tokens generated outputs are fresh");
  }
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}

async function collectFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(filePath)));
    } else if (entry.isFile()) {
      files.push(filePath);
    }
  }
  return files;
}
