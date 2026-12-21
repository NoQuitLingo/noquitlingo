import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";

export async function generateAssistantContract(root, check) {
  const result = spawnSync(
    "uv",
    ["run", "python", "-m", "app.models.assistant"],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PYTHONUTF8: "1" },
    },
  );
  if (result.status !== 0) throw new Error("Assistant schema export failed");
  const { "x-model-providers": providers, ...schema } = JSON.parse(
    result.stdout,
  );
  const { $defs, ...message } = JSON.parse(
    JSON.stringify(schema).replaceAll("#/$defs/", "#/components/schemas/"),
  );
  const ast = await openapiTS(
    {
      openapi: "3.1.0",
      info: { title: "Assistant v2", version: "2" },
      paths: {},
      components: { schemas: { ...$defs, AssistantMessage: message } },
    },
    { defaultNonNullable: false },
  );
  const declarations =
    COMMENT_HEADER +
    astToString(ast) +
    '\nexport type AssistantMessage = components["schemas"]["AssistantMessage"];\nexport declare function isAssistantMessage(value: unknown): value is AssistantMessage;\n';
  // Compile at build time: Electron CSP and Hermes must not require eval/new Function.
  const ajv = new Ajv2020({
    inlineRefs: false,
    code: { source: true, esm: true },
    addUsedSchema: false,
  });
  const source = standalone(ajv, ajv.compile(schema));
  const { outputFiles } = await build({
    stdin: {
      contents: source + "\nexport { validate as isAssistantMessage };",
      resolveDir: root,
    },
    alias: {
      "ajv/dist/runtime/ucs2length": resolve(
        root,
        "scripts/assistant-string-length.cjs",
      ),
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    minify: true,
    target: "es2020",
  });
  // Preferences validate the public ID without loading the full socket validator.
  const modelIds = schema.$defs.Start.properties.model_id.enum;
  if (
    modelIds.length !== Object.keys(providers).length ||
    !modelIds.every((id) => Object.hasOwn(providers, id))
  )
    throw new Error("Assistant model IDs and provider bindings differ");
  for (const [file, value] of [
    ["assistant-v2.d.ts", declarations],
    [
      "assistant-models.generated.ts",
      "// Generated from app/models/assistant; do not edit.\n" +
        `export const assistantModelProviders = ${JSON.stringify(providers, null, 2)} as const;\n`,
    ],
    [
      "assistant-v2.js",
      "// Generated from app/models/assistant; do not edit.\n" +
        outputFiles[0].text,
    ],
  ]) {
    const path = resolve(root, "packages/api/src", file);
    const existing = await readFile(path, "utf8").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing === value) continue;
    if (check) throw new Error(`Stale ${file}; run pnpm gen:types`);
    await writeFile(path, value, "utf8");
  }
}
