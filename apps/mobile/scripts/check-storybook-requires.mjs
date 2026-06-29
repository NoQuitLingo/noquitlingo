import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const STORYBOOK_REQUIRES_PATH = path.join(
  process.cwd(),
  ".rnstorybook",
  "storybook.requires.ts",
);

export function normalizeGeneratedRequires(source) {
  return source
    .replaceAll("[\\\\/]", "\\/")
    .replaceAll("[^\\\\/]", "[^/]");
}

export function areGeneratedRequiresEquivalent(original, generated) {
  return normalizeGeneratedRequires(original) === normalizeGeneratedRequires(generated);
}

async function main() {
  const original = await fs.readFile(STORYBOOK_REQUIRES_PATH, "utf8");
  let generated = original;
  let generatorResult;

  try {
    const pnpmCli = process.env.npm_execpath;
    const command = pnpmCli ? process.execPath : "pnpm";
    const args = pnpmCli
      ? [pnpmCli, "exec", "sb-rn-get-stories"]
      : ["exec", "sb-rn-get-stories"];
    generatorResult = spawnSync(command, args, {
      cwd: process.cwd(),
      stdio: "inherit",
      shell: false,
    });

    if (generatorResult.error) {
      throw generatorResult.error;
    }

    if (generatorResult.status !== 0) {
      process.exitCode = generatorResult.status ?? 1;
      return;
    }

    generated = await fs.readFile(STORYBOOK_REQUIRES_PATH, "utf8");
  } finally {
    await fs.writeFile(STORYBOOK_REQUIRES_PATH, original, "utf8");
  }

  if (!areGeneratedRequiresEquivalent(original, generated)) {
    console.error(
      "[storybook-requires] .rnstorybook/storybook.requires.ts is stale. Run `pnpm --filter @lumoralingo/mobile storybook-generate` and commit the generated file.",
    );
    process.exitCode = 1;
    return;
  }

  console.log("[storybook-requires] generated storybook.requires.ts is fresh");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("[storybook-requires] failed to check generated requires file");
    console.error(error);
    process.exitCode = 1;
  });
}
