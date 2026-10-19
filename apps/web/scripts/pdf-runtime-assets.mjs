import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const packageRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const { version } = require("pdfjs-dist/package.json");

// PDF.js appends these filenames internally, including dynamic fallback imports.
// Preserve names in a versioned directory instead of Vite's individually hashed URLs.
export const pdfRuntimeAssetPrefix = `pdfjs/${version}/wasm/`;
export const pdfImageDecoderFiles = [
  "jbig2.wasm",
  "jbig2_nowasm_fallback.js",
  "openjpeg.wasm",
  "openjpeg_nowasm_fallback.js",
  "qcms_bg.wasm",
];
export const installedPdfRuntimeDirectory = path.join(packageRoot, "wasm");

export function pdfRuntimeAssetsPlugin() {
  let sources;
  const readSources = () =>
    (sources ??= readdir(installedPdfRuntimeDirectory).then(
      async (names) =>
        new Map(
          await Promise.all(
            [
              ...pdfImageDecoderFiles,
              ...names.filter((name) => name.startsWith("LICENSE_")),
            ].map(async (name) => [
              name,
              await readFile(path.join(installedPdfRuntimeDirectory, name)),
            ]),
          ),
        ),
    ));
  return {
    name: "lumoralingo-pdf-runtime-assets",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const prefix = `${server.config.base}${pdfRuntimeAssetPrefix}`;
        const pathname = new URL(request.url || "/", "http://lumoralingo.local")
          .pathname;
        if (!pathname.startsWith(prefix)) return next();
        try {
          const name = pathname.slice(prefix.length);
          const source = (await readSources()).get(name);
          if (!source) return next();
          response.setHeader(
            "Content-Type",
            name.endsWith(".wasm")
              ? "application/wasm"
              : name.endsWith(".js")
                ? "text/javascript; charset=utf-8"
                : "text/plain; charset=utf-8",
          );
          response.setHeader("Content-Length", source.length);
          response.end(request.method === "HEAD" ? undefined : source);
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      for (const [name, source] of await readSources()) {
        this.emitFile({
          type: "asset",
          fileName: `${pdfRuntimeAssetPrefix}${name}`,
          source,
        });
      }
    },
  };
}
