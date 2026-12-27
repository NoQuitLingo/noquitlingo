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
  charset: "utf8",
  target: ["chrome107", "safari16.4"],
  minify: true,
  legalComments: "inline",
  write: false,
  metafile: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    // Let esbuild eliminate browser-only cache imports before resolution.
    "import.meta.env.MODE": '"native-pdf"',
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
const ranges = {};
let files = "";
const notices = {};
for (const [key, bytes] of assets) {
  if (!bytes.length) throw new Error(`Empty PDF.js asset ${key}`);
  if (path.basename(key).startsWith("LICENSE")) notices[key] = bytes.toString();
  else {
    // Base64 is ASCII. The same offsets index the portable string and the
    // verified APK byte stream without parsing all fonts to read one CMap.
    const encoded = bytes.toString("base64");
    ranges[key] = [files.length, encoded.length];
    files += encoded;
  }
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
  return `const localRanges = ${JSON.stringify(ranges)};
    function localBytes(key) {
      if (!Object.hasOwn(localRanges, key)) throw new Error("Unknown PDF.js asset");
      const [start, length] = localRanges[key];
      let encoded;
      if (globalThis.noQuitLingoPdfFiles) {
        encoded = globalThis.noQuitLingoPdfFiles.slice(start, start + length);
      } else {
        // Worker-only synchronous reads also support PDF.js's sync ICC path.
        const xhr = new XMLHttpRequest();
        xhr.open("GET", new URL("files/" + start + "-" + length, import.meta.url), false);
        xhr.send();
        if (xhr.status !== 200) throw new Error("Missing PDF.js asset");
        encoded = xhr.responseText;
      }
      if (encoded.length !== length) throw new Error("Invalid PDF.js asset");
      if (Uint8Array.fromBase64) return Uint8Array.fromBase64(encoded);
      const raw = atob(encoded);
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
  // Component CSS belongs in the reader's inline stylesheet. The worker
  // must still be JS only, and neither bundle may reference other files.
  const script = outputFiles.find(
    (file) => file.path === path.join(root, "reader.js"),
  );
  const css =
    entry === "bundledPdfEntry.tsx"
      ? outputFiles.find((file) => file.path === path.join(root, "reader.css"))
      : undefined;
  if (
    !script ||
    outputFiles.length !== (css ? 2 : 1) ||
    Object.values(metafile.outputs).some((row) => row.imports.length)
  )
    throw new Error(
      `Native PDF ${entry} must be a single, self-contained module`,
    );
  return {
    code: script.text,
    css: css?.text ?? "",
    inputs: Object.keys(metafile.inputs),
  };
}
const worker = await bundle("pdfWorkerCompat.mjs", (plugin) => {
  plugin.onLoad({ filter: /[/\\]pdf\.worker\.mjs$/ }, async ({ path }) => ({
    contents: bundledWorker(await readFile(path, "utf8")),
  }));
});
const locales = new Set();
const reader = await bundle("bundledPdfEntry.tsx", (plugin) => {
  // The browser composition root also imports the desktop, podcast, learning
  // and library stores. Native can only use the host-owned cache adapter.
  plugin.onResolve({ filter: /\/webClientCache$/ }, () => ({
    path: path.join(root, "src/lib/nativePdfClientCache.ts"),
  }));
  plugin.onResolve({ filter: /pdfWorkerCompat\.mjs\?worker&url$/ }, () => ({
    path: "worker",
    namespace: "native-pdf",
  }));
  plugin.onLoad({ filter: /.*/, namespace: "native-pdf" }, () => ({
    contents: `const inline = document.getElementById("pdf-worker");
      export default inline ? URL.createObjectURL(new Blob([inline.textContent], {type:"text/javascript"})) : "";`,
  }));
  // Keep the shared locale loader, fallback and RTL behavior; don't duplicate
  // the unrelated podcast, player, settings, etc. catalogs in the WebView.
  plugin.onLoad(
    { filter: /[/\\]i18n[/\\]src[/\\]locales[/\\].*\.json$/ },
    async ({ path: file }) => {
      if (path.basename(file) === "content.json") {
        locales.add(path.basename(path.dirname(file)));
        const { pdf, pageProgress } = JSON.parse(await readFile(file, "utf8"));
        return {
          contents: JSON.stringify({ pdf, pageProgress }),
          loader: "json",
        };
      }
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
  !reader.inputs.includes("src/lib/nativePdfClientCache.ts") ||
  reader.inputs.includes("src/lib/webClientCache.ts") ||
  reader.inputs.includes("src/views/pdf/webPdfPages.ts") ||
  !worker.code.includes("noQuitLingoVerifiedPageTree")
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
  entryPoints: [require.resolve("@noquitlingo/ui-tokens/generated/css")],
  bundle: true,
  write: false,
  minify: true,
});
const css = (
  await transform(`${tokens.text}\n${styles.css}\n${reader.css}`, {
    loader: "css",
    minify: true,
  })
).code;
if (/@import\b/i.test(css))
  throw new Error("Native PDF CSS must be self-contained");
const integrity = (code) =>
  `sha256-${createHash("sha256").update(code).digest("base64")}`;
// Keep CSS in the signed module so Android need not send a second large
// string through Hermes. Install it synchronously before mounting React.
const readerCode = `document.head.appendChild(document.createElement("style")).textContent=${JSON.stringify(css)};\n${reader.code}`;
const scriptHash = integrity(readerCode);
if (
  /<\/script/i.test(readerCode) ||
  /<\/script/i.test(worker.code) ||
  /<\/style/i.test(css)
)
  throw new Error("Unsafe inline PDF asset");
function shell(scripts, policy = "", connections = "") {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src '${scriptHash}' ${policy}'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'self'${connections}">
</head><body><div id="root" data-pdf-host="__PDF_HOST__"></div>
${scripts}</body></html>`;
}
// Keep a single Metro asset, usable without a custom client on iOS and in dev.
const html =
  shell(`<script type="application/json" id="pdf-licenses">${JSON.stringify(notices).replaceAll("<", "\\u003c")}</script>
<script type="text/plain" id="pdf-worker">globalThis.noQuitLingoPdfFiles="${files}";\n${worker.code}</script>
<script type="module">${readerCode}</script>`);
const manifest = {
  version: 1,
  ...fingerprint(html),
  reader: fingerprint(readerCode),
  styles: fingerprint(css),
  locales: [...locales].sort(),
  worker: fingerprint(worker.code),
  pdfjs: pdfRuntimeRoot,
  assets: Object.fromEntries(
    Array.from(assets, ([key, bytes]) => [
      key,
      { ...fingerprint(bytes), range: ranges[key] },
    ]),
  ),
};
// Android's WebViewClient verifies the whole asset off the UI thread and
// serves only these immutable byte ranges. Never send the multi-MB HTML
// through Hermes, or turn the logical document URL into a navigation.
const prefix = `https://appassets.androidplatform.net/noquitlingo-pdf/${manifest.sha256}/`;
const locationOf = (code) => {
  const offset = html.indexOf(code);
  if (offset < 0) throw new Error("Missing packaged PDF component");
  return [Buffer.byteLength(html.slice(0, offset)), Buffer.byteLength(code)];
};
const header = [
  "noquitlingo-pdf-v1",
  manifest.bytes,
  manifest.sha256,
  ...locationOf(readerCode),
  ...locationOf(worker.code),
  ...locationOf(files),
].join(":");
const preload = (
  await transform(
    await readFile(
      path.join(root, "scripts/native-pdf-worker-start.js"),
      "utf8",
    ),
    {
      minify: true,
      define: {
        WORKER_URL: JSON.stringify(`${prefix}worker.mjs`),
      },
    },
  )
).code;
const android =
  `<!--${header}-->` +
  shell(
    `<script type="application/x-noquitlingo-pdf">${preload}</script>\n<script type="application/x-noquitlingo-pdf" crossorigin="anonymous" integrity="${scriptHash}" src="${prefix}reader.mjs"></script>`,
    `'${integrity(preload)}' ${prefix}worker.mjs `,
    ` ${prefix}files/`,
  );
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
  "native-pdf-reader-android.json",
  JSON.stringify({ shell: android }),
);
await publish(
  "native-pdf-reader-manifest.json",
  JSON.stringify(manifest, null, 2),
);
