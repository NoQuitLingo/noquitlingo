import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(desktopRoot, "package.json"));
const {
  getCollectorByPackageManager,
  PM,
} = require("app-builder-lib/out/node-module-collector/index.js");
const { TmpDir } = require("temp-file");

function manifest(directory) {
  return JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
}

function flatten(modules) {
  return modules.flatMap((module) => [
    module,
    ...flatten(module.dependencies ?? []),
  ]);
}

test(
  "packaging collects complete production dependencies without scanning extraneous packages",
  { timeout: 60_000 },
  async () => {
    const temp = new TmpDir("desktop-dependency-collector");
    try {
      const collector = getCollectorByPackageManager(
        PM.PNPM,
        desktopRoot,
        temp,
      );
      assert.equal(collector.installOptions.manager, PM.TRAVERSAL);
      const { nodeModules } = await collector.getNodeModules({
        packageName: manifest(desktopRoot).name,
      });
      const modules = flatten(nodeModules);
      const names = new Set(modules.map((module) => module.name));
      for (const name of Object.keys(manifest(desktopRoot).dependencies)) {
        assert(
          names.has(name),
          `Missing Desktop production dependency: ${name}`,
        );
      }
      const updater = modules.find(
        (module) => module.name === "electron-updater",
      );
      assert(updater);
      for (const name of Object.keys(manifest(updater.dir).dependencies)) {
        assert(names.has(name), `Missing updater dependency: ${name}`);
      }
      assert(!names.has("electron-builder"));
      assert(!names.has("playwright"));
      for (const module of modules) {
        assert.equal(
          manifest(module.dir).version,
          module.version,
          `Wrong installed version for ${module.name}`,
        );
      }
    } finally {
      await temp.cleanup();
    }
  },
);
