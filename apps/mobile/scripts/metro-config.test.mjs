import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repoRoot = path.resolve(mobileRoot, "../..");
const appsRoot = path.join(repoRoot, "apps");
const mobilePackage = require(path.join(mobileRoot, "package.json"));

function loadMetroConfig() {
  const configPath = require.resolve(path.join(mobileRoot, "metro.config.cjs"));
  delete require.cache[configPath];
  return require(configPath);
}

function normalizePath(value) {
  return path.resolve(value).toLowerCase();
}

function isBlocked(blockList, filePath) {
  const normalized = filePath.replaceAll(path.sep, "/");
  return blockList.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(normalized);
  });
}

// Load Expo and NativeWind during collection; each assertion below still
// reloads the project config without timing their first dependency import.
loadMetroConfig();

describe("mobile Metro config", () => {
  it("prepares a verified, self-contained Android/iOS PDF reader before asset resolution", () => {
    const { resolver } = loadMetroConfig();
    const file = path.join(mobileRoot, ".expo/native-pdf-reader.bin");
    expect(resolver.assetExts).toContain("bin");
    expect(isBlocked(resolver.blockList, file)).toBe(false);
    const html = fs.readFileSync(file, "utf8");
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(mobileRoot, ".expo/native-pdf-reader-manifest.json"),
        "utf8",
      ),
    );
    expect(manifest.bytes).toBe(Buffer.byteLength(html));
    expect(manifest.sha256).toBe(
      createHash("sha256").update(html).digest("hex"),
    );
    expect(html.match(/__PDF_HOST__/g)).toHaveLength(1);
    const markup = html.replace(/(<script\b[^>]*>)[^]*?(<\/script>)/gi, "$1$2");
    expect(/<script\b[^>]+\bsrc\s*=|<link\b|@import\b/i.test(markup)).toBe(
      false,
    );
    const script = /<script type="module">([^]*?)<\/script>/.exec(html)[1];
    expect(html).toContain(
      `'sha256-${createHash("sha256").update(script).digest("base64")}'`,
    );
    expect(manifest.locales).toEqual(
      expect.arrayContaining(["en-US", "ar-SA", "zh-CN"]),
    );
    for (const name of [
      "LICENSE",
      "cmaps/Adobe-Japan1-UCS2.bcmap",
      "standard_fonts/LiberationSans-Regular.ttf",
      "iccs/CGATS001Compat-v2-micro.icc",
      "wasm/jbig2.wasm",
      "wasm/openjpeg.wasm",
      "wasm/openjpeg_nowasm_fallback.js",
      "wasm/LICENSE_QCMS",
    ]) {
      const key = `/${manifest.pdfjs}${name}`;
      expect(manifest.assets[key].bytes).toBeGreaterThan(0);
      expect(html).toContain(key);
    }
  });

  it("pins Android's inert shell to the exact packaged module and PDF.js resource bytes", () => {
    const asset = (name) =>
      fs.readFileSync(
        path.join(mobileRoot, ".expo", `native-pdf-reader${name}`),
      );
    const { shell } = JSON.parse(asset("-android.json"));
    const bytes = asset(".bin");
    const manifest = JSON.parse(asset("-manifest.json"));
    const hash = (data, encoding = "hex") =>
      createHash("sha256").update(data).digest(encoding);
    const [size, digest, ...ranges] = shell
      .match(/^<!--noquitlingo-pdf-v1:([^>]+)-->/)[1]
      .split(":");
    expect([Number(size), digest]).toEqual([bytes.length, hash(bytes)]);
    expect(ranges).toHaveLength(6);
    const [reader, worker, files] = [0, 2, 4].map((i) => {
      const start = Number(ranges[i]);
      return bytes.subarray(start, start + Number(ranges[i + 1]));
    });
    expect(hash(reader)).toBe(manifest.reader.sha256);
    expect(hash(worker)).toBe(manifest.worker.sha256);
    for (const [name, expected] of Object.entries(manifest.assets)) {
      if (path.basename(name).startsWith("LICENSE")) continue;
      const [offset, length] = expected.range;
      const encoded = files.toString("ascii", offset, offset + length);
      expect(hash(Buffer.from(encoded, "base64")), name).toBe(expected.sha256);
    }
    const prefix = `https://appassets.androidplatform.net/noquitlingo-pdf/${digest}/`;
    const scripts = [
      ...shell.matchAll(
        /<script type="application\/x-noquitlingo-pdf"([^>]*)>([^]*?)<\/script>/g,
      ),
    ];
    expect(scripts).toHaveLength(2);
    expect(shell).not.toContain('<script type="module"');
    expect(shell.match(/__PDF_HOST__/g)).toHaveLength(1);
    expect(shell).toContain(`'sha256-${hash(scripts[0][2], "base64")}'`);
    expect(shell).toContain(`'sha256-${hash(reader, "base64")}'`);
    expect(scripts[1][1]).toContain(
      `integrity="sha256-${hash(reader, "base64")}"`,
    );
    expect(scripts[1][1]).toContain(`src="${prefix}reader.mjs"`);
    expect(scripts[0][2]).toContain(`${prefix}worker.mjs`);
    expect(shell).toContain(`connect-src 'self' ${prefix}files/"`);
  });

  it("watches source workspaces without watching hoisted node_modules or sibling apps", () => {
    const config = loadMetroConfig();
    const watchFolders = new Set(config.watchFolders.map(normalizePath));
    const resolverNodeModulesPaths = new Set(
      config.resolver.nodeModulesPaths.map(normalizePath),
    );
    const workspaceNodeModules = normalizePath(
      path.join(repoRoot, "node_modules"),
    );

    expect(watchFolders).toContain(normalizePath(mobileRoot));
    expect(watchFolders).not.toContain(workspaceNodeModules);
    expect(resolverNodeModulesPaths).toContain(workspaceNodeModules);

    const declaredDependencies = {
      ...mobilePackage.dependencies,
      ...mobilePackage.devDependencies,
    };
    const workspaceDependencyNames = Object.entries(declaredDependencies)
      .filter(([, range]) => range.startsWith("workspace:"))
      .map(([name]) => name);

    expect(workspaceDependencyNames.length).toBeGreaterThan(0);
    for (const dependencyName of workspaceDependencyNames) {
      const packageLink = path.join(
        mobileRoot,
        "node_modules",
        ...dependencyName.split("/"),
      );
      expect(fs.existsSync(packageLink), dependencyName).toBe(true);
      expect(watchFolders, dependencyName).toContain(
        normalizePath(fs.realpathSync.native(packageLink)),
      );
    }

    const watchedSiblingApps = [...watchFolders].filter((folder) => {
      const parent = normalizePath(path.dirname(folder));
      return (
        parent === normalizePath(appsRoot) &&
        folder !== normalizePath(mobileRoot)
      );
    });
    expect(watchedSiblingApps).toEqual([]);
  });

  it("limits configured cache reads before they reach Expo's file store", async () => {
    const { getDefaultConfig } = require("expo/metro-config");
    const Store = getDefaultConfig(mobileRoot).cacheStores[0].constructor;
    let active = 0;
    let peak = 0;
    const get = vi
      .spyOn(Store.prototype, "get")
      .mockImplementation(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
        return null;
      });
    try {
      const config = loadMetroConfig();
      const results = await Promise.all(
        Array.from({ length: 200 }, () =>
          config.cacheStores[0].get(Buffer.from("key")),
        ),
      );
      expect(results).toHaveLength(200);
      expect(get).toHaveBeenCalledTimes(200);
      expect(peak).toBeLessThanOrEqual(64);
    } finally {
      get.mockRestore();
    }
  });

  it("blocks volatile browser test output directories", () => {
    const config = loadMetroConfig();
    const blockList = Array.isArray(config.resolver.blockList)
      ? config.resolver.blockList
      : [config.resolver.blockList];

    expect(isBlocked(blockList, "test-results/example/result.json")).toBe(true);
    expect(isBlocked(blockList, "playwright-report/index.html")).toBe(true);
    expect(isBlocked(blockList, "src/test-results-helper.ts")).toBe(false);
  });
});
