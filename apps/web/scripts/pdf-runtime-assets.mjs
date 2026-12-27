import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const packageRoot = path.dirname(require.resolve("pdfjs-dist/package.json"));
const { version } = require("pdfjs-dist/package.json");

// PDF.js appends these filenames internally, including dynamic fallback imports.
// Preserve names in a versioned directory instead of Vite's individually hashed URLs.
export const pdfRuntimeRoot = `pdfjs/${version}/`;
export const pdfRuntimeAssetPrefix = `${pdfRuntimeRoot}wasm/`;
export const pdfImageDecoderFiles = [
  "jbig2.wasm",
  "jbig2_nowasm_fallback.js",
  "openjpeg.wasm",
  "openjpeg_nowasm_fallback.js",
  "qcms_bg.wasm",
];
export const installedPdfRuntimeDirectory = path.join(packageRoot, "wasm");

/** Native ships a closed asset set. Keep the original paths, including notices,
 * so PDF.js can resolve its own font/CMap names without an HTTP fallback. */
export async function readNativePdfRuntimeAssets() {
  const paths = ["LICENSE"];
  for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
    for (const name of (await readdir(path.join(packageRoot, dir))).sort()) {
      if (
        name.startsWith("LICENSE") ||
        (dir === "wasm"
          ? pdfImageDecoderFiles.includes(name)
          : /\.(bcmap|pfb|ttf|icc)$/.test(name))
      )
        paths.push(`${dir}/${name}`);
    }
  }
  for (const required of [
    "cmaps/Adobe-Japan1-UCS2.bcmap",
    "cmaps/LICENSE",
    "standard_fonts/FoxitSerif.pfb",
    "standard_fonts/LiberationSans-Regular.ttf",
    "standard_fonts/LICENSE_FOXIT",
    "standard_fonts/LICENSE_LIBERATION",
    "iccs/CGATS001Compat-v2-micro.icc",
    "iccs/LICENSE",
    ...pdfImageDecoderFiles.map((name) => `wasm/${name}`),
    ...["JBIG2", "OPENJPEG", "QCMS"].flatMap((name) => [
      `wasm/LICENSE_${name}`,
      `wasm/LICENSE_PDFJS_${name}`,
    ]),
  ]) {
    if (!paths.includes(required))
      throw new Error(`Missing PDF.js ${required}`);
  }
  return new Map(
    await Promise.all(
      paths.map(async (file) => [
        `/${pdfRuntimeRoot}${file}`,
        await readFile(path.join(packageRoot, file)),
      ]),
    ),
  );
}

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
    name: "noquitlingo-pdf-runtime-assets",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const prefix = `${server.config.base}${pdfRuntimeAssetPrefix}`;
        const pathname = new URL(request.url || "/", "http://noquitlingo.local")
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
