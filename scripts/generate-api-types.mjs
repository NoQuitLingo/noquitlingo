#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";
import { generateLanguageContract } from "./generate-language-contract.mjs";
import { generateAssistantContract } from "./generate-assistant-contract.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const destinations = [
  resolve(repoRoot, "packages/api/src/schema.d.ts"),
  resolve(repoRoot, "apps/web/src/types/schema.d.ts"),
];

function repoRelative(path) {
  return relative(repoRoot, path).replaceAll("\\", "/");
}

function exportCurrentOpenApi() {
  const result = spawnSync(
    "uv",
    ["run", "python", "scripts/export_openapi.py"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, PYTHONUTF8: "1" },
      maxBuffer: 16 * 1024 * 1024,
    },
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      ["OpenAPI export failed.", result.stdout?.trim(), result.stderr?.trim()]
        .filter(Boolean)
        .join("\n"),
    );
  }

  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `OpenAPI exporter returned invalid JSON: ${error.message}`,
      {
        cause: error,
      },
    );
  }
}

async function readOpenApiFromStdin() {
  process.stdin.setEncoding("utf8");
  let source = "";
  for await (const chunk of process.stdin) {
    source += chunk;
  }

  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`OpenAPI stdin contained invalid JSON: ${error.message}`, {
      cause: error,
    });
  }
}

async function generateSchemaDeclaration({
  useStdin = false,
  check = false,
} = {}) {
  const openapi = useStdin
    ? await readOpenApiFromStdin()
    : exportCurrentOpenApi();
  if (!useStdin || openapi.components?.schemas?.VocabularyLogRequest) {
    await generateLanguageContract(repoRoot, openapi, check);
  }
  const ast = await openapiTS(openapi);
  return COMMENT_HEADER + astToString(ast);
}

async function checkDestinations(generated) {
  const stale = [];
  for (const destination of destinations) {
    let committed;
    try {
      committed = await readFile(destination, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
    if (committed !== generated) {
      stale.push(destination);
    }
  }

  if (stale.length > 0) {
    const relativePaths = stale.map(repoRelative);
    throw new Error(
      [
        "Generated API schema is stale:",
        ...relativePaths.map((path) => `  - ${path}`),
        "Run `pnpm gen:types` and commit both destinations.",
      ].join("\n"),
    );
  }

  console.log("Generated API schemas are fresh and byte-identical.");
}

async function writeDestinations(generated) {
  await Promise.all(
    destinations.map((destination) =>
      writeFile(destination, generated, "utf8"),
    ),
  );
  for (const destination of destinations) {
    console.log(`Generated ${repoRelative(destination)}`);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const supported = new Set(["--check", "--stdin"]);
  const unknown = [...args].filter((arg) => !supported.has(arg));
  if (unknown.length > 0) {
    throw new Error(`Unknown argument(s): ${unknown.join(", ")}`);
  }

  await generateAssistantContract(repoRoot, args.has("--check"));
  const generated = await generateSchemaDeclaration({
    useStdin: args.has("--stdin"),
    check: args.has("--check"),
  });
  if (args.has("--check")) {
    await checkDestinations(generated);
  } else {
    await writeDestinations(generated);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
