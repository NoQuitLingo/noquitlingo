import { copyFile } from "node:fs/promises";
import { build } from "esbuild";

// Bundle the generated tables so the published module is directly importable in browsers and Node.
await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2020",
  outfile: "dist/index.js",
});
for (const name of ["contracts.js", "contracts.d.ts"])
  await copyFile("src/" + name, "dist/" + name);
