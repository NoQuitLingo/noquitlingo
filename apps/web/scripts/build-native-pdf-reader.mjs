import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import autoprefixer from "autoprefixer";
import tailwind from "../tailwind.config.js";
import {
  pdfRuntimeRoot,
  readNativePdfRuntimeAssets,
} from "./pdf-runtime-assets.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(root, "../mobile/.expo");
const fingerprint = (data) => ({
  bytes: Buffer.byteLength(data),
  sha256: createHash("sha256").update(data).digest("hex"),
});
const options = {
  absWorkingDir: root,
  platform: "browser",
  bundle: true,
  format: "esm",
  target: ["chrome107", "safari16.4"],
  minify: true,
  legalComments: "inline",
  write: false,
  metafile: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    "import.meta.env": JSON.stringify({
      MODE: "native-pdf",
      BASE_URL: "/",
      PROD: true,
      DEV: false,
    }),
    "import.meta.hot": "undefined",
  },
};

// A blob worker has no directory. Adapt only PDF.js's three public-resource
// reads in this build, leaving its document transport and the hosted worker
// untouched. Fail the build on upstream drift instead of trying the network.
const assets = await readNativePdfRuntimeAssets();
const binaries = {};
const notices = {};
for (const [key, bytes] of assets) {
  if (!bytes.length) throw new Error(`Empty PDF.js asset ${key}`);
  if (path.basename(key).startsWith("LICENSE")) notices[key] = bytes.toString();
  else binaries[key] = bytes.toString("base64");
}
function bundledWorker(source) {
  for (const [pattern, replacement] of [
    [
      /async function fetchBinaryData\(url\) \{[^]*?\n\}/g,
      "async function fetchBinaryData(url) { return localBytes(url); }",
    ],
    [
      /function fetchSync\(url\) \{[^]*?\n\}/g,
      "function fetchSync(url) { return localBytes(url).buffer; }",
    ],
    [
      /`\$\{WasmImage\.#wasmUrl\}\$\{this\._noWasmFilename\}`/g,
      'URL.createObjectURL(new Blob([localBytes(WasmImage.#wasmUrl + this._noWasmFilename)], { type: "text/javascript" }))',
    ],
  ]) {
    if (source.match(pattern)?.length !== 1)
      throw new Error(`Review native PDF.js asset adapter: ${pattern}`);
    source = source.replace(pattern, replacement);
  }
  return `const localFiles = ${JSON.stringify(binaries)};
    function localBytes(key) {
      if (!Object.hasOwn(localFiles, key)) throw new Error("Unknown PDF.js asset");
      const raw = atob(localFiles[key]);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      return bytes;
    }
    ${source}`;
}

async function bundle(entry, setup) {
  const { outputFiles, metafile } = await build({
    ...options,
    entryPoints: [`src/views/pdf/${entry}`],
    outfile: "reader.js",
    plugins: [{ name: "native-pdf", setup }],
  });
  if (
    outputFiles.length !== 1 ||
    Object.values(metafile.outputs).some((row) => row.imports.length)
  )
    throw new Error(
      `Native PDF ${entry} must be a single, self-contained module`,
    );
  return { code: outputFiles[0].text, inputs: Object.keys(metafile.inputs) };
}
const worker = await bundle("pdfWorkerCompat.mjs", (plugin) => {
  plugin.onLoad({ filter: /[/\\]pdf\.worker\.mjs$/ }, async ({ path }) => ({
    contents: bundledWorker(await readFile(path, "utf8")),
  }));
});
const locales = new Set();
const reader = await bundle("bundledPdfEntry.tsx", (plugin) => {
  plugin.onResolve({ filter: /pdfWorkerCompat\.mjs\?worker&url$/ }, () => ({
    path: "worker",
    namespace: "native-pdf",
  }));
  plugin.onLoad({ filter: /.*/, namespace: "native-pdf" }, () => ({
    contents: `export default URL.createObjectURL(new Blob([${JSON.stringify(worker.code)}], {type:"text/javascript"}))`,
  }));
  // Keep the shared locale loader, fallback and RTL behavior; don't duplicate
  // the unrelated podcast, player, settings, etc. catalogs in the WebView.
  plugin.onLoad(
    { filter: /[/\\]i18n[/\\]src[/\\]locales[/\\].*\.json$/ },
    ({ path: file }) => {
      if (path.basename(file) === "content.json")
        locales.add(path.basename(path.dirname(file)));
      if (!/^(common|content|errors)\.json$/.test(path.basename(file)))
        return { contents: "{}", loader: "json" };
    },
  );
});
if (
  !locales.has("en-US") ||
  !locales.has("ar-SA") ||
  !locales.has("zh-CN") ||
  !reader.inputs.includes("native-pdf:worker") ||
  !worker.code.includes("lumoraVerifiedPageTree")
)
  throw new Error("Missing native PDF catalogs or patched worker");

const from = path.join(root, "src/index.css");
const content = reader.inputs
  .filter((file) => file.startsWith("src/"))
  .map((file) => path.join(root, file));
const styles = await postcss([
  tailwindcss({ ...tailwind, content }),
  autoprefixer(),
]).process(await readFile(from, "utf8"), { from });
const {
  outputFiles: [tokens],
} = await build({
  entryPoints: [require.resolve("@lumoralingo/ui-tokens/generated/css")],
  bundle: true,
  write: false,
  minify: true,
});
const css = (
  await transform(`${tokens.text}\n${styles.css}`, {
    loader: "css",
    minify: true,
  })
).code;
if (/@import\b/i.test(css))
  throw new Error("Native PDF CSS must be self-contained");
const scriptHash = createHash("sha256").update(reader.code).digest("base64");
if (/<\/script/i.test(reader.code) || /<\/style/i.test(css))
  throw new Error("Unsafe inline PDF asset");
const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src 'sha256-${scriptHash}' 'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'self'">
<style>${css}</style></head><body><div id="root" data-pdf-host="__PDF_HOST__"></div>
<script type="application/json" id="pdf-licenses">${JSON.stringify(notices).replaceAll("<", "\\u003c")}</script>
<script type="module">${reader.code}</script></body></html>`;
const manifest = {
  version: 1,
  ...fingerprint(html),
  reader: fingerprint(reader.code),
  styles: fingerprint(css),
  locales: [...locales].sort(),
  worker: fingerprint(worker.code),
  pdfjs: pdfRuntimeRoot,
  assets: Object.fromEntries(
    Array.from(assets, ([key, bytes]) => [key, fingerprint(bytes)]),
  ),
};
async function publish(name, content) {
  const target = path.join(output, name);
  if ((await readFile(target, "utf8").catch(() => null)) === content) return;
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, content);
  await rename(temp, target);
}
await mkdir(output, { recursive: true });
await publish("native-pdf-reader.bin", html);
await publish(
  "native-pdf-reader-manifest.json",
  JSON.stringify(manifest, null, 2),
);
