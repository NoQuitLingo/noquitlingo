import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
import { build } from "esbuild";
import openapiTS, { astToString, COMMENT_HEADER } from "openapi-typescript";

const publicTypes = [
  "VocabularyLogRequest",
  "VocabularyLogWriteResponse",
  "VocabularyLogItem",
  "LexicalMasteryRequest",
  "LexicalMasteryResponse",
  "HighlightStateResponse",
];

// The extension ships no backend HTTP client or runtime schema compiler.
export async function generateLanguageContract(root, openapi, check) {
  const schemas = {};
  function include(name) {
    if (Object.hasOwn(schemas, name)) return;
    const schema = openapi.components.schemas[name];
    if (!schema) throw new Error(`Missing language contract ${name}`);
    schemas[name] = schema;
    for (const ref of JSON.stringify(schema).matchAll(
      /"\$ref":"#\/components\/schemas\/([^"]+)"/g,
    ))
      include(ref[1]);
  }
  publicTypes.forEach(include);
  const ast = await openapiTS(
    {
      openapi: "3.1.0",
      info: openapi.info,
      paths: {},
      components: { schemas },
    },
    { defaultNonNullable: false },
  );
  const declarations =
    COMMENT_HEADER +
    astToString(ast) +
    publicTypes
      .map(
        (name) =>
          `\nexport type ${name} = components["schemas"]["${name}"];\nexport declare function is${name}(value: unknown): value is ${name};\n`,
      )
      .join("");
  const ajv = new Ajv2020({
    code: { source: true, esm: true },
    inlineRefs: false,
    validateFormats: false,
  });
  for (const [name, schema] of Object.entries(schemas)) {
    const source = JSON.stringify(schema).replaceAll(
      "#/components/schemas/",
      "urn:noquitlingo:",
    );
    ajv.addSchema(JSON.parse(source), `urn:noquitlingo:${name}`);
  }
  const source = standalone(
    ajv,
    Object.fromEntries(
      publicTypes.map((name) => [`is${name}`, `urn:noquitlingo:${name}`]),
    ),
  );
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: root },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    minify: true,
    target: "es2020",
  });
  for (const [file, content] of [
    ["contracts.d.ts", declarations],
    [
      "contracts.js",
      "// Generated from FastAPI OpenAPI. Do not edit.\n" + outputFiles[0].text,
    ],
  ]) {
    const path = resolve(root, "packages/language-core/src", file);
    const existing = await readFile(path, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (existing?.replaceAll("\r\n", "\n") === content) continue;
    if (check) throw new Error(`Stale ${file}; run pnpm gen:types`);
    await writeFile(path, content);
  }
}
