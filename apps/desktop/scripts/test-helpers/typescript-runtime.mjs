import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";

export function executeDesktopTs(source, dependencies = {}, globals = {}) {
  const exports = {};
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    {
      exports,
      require(name) {
        if (!(name in dependencies))
          throw new Error(`Unexpected test dependency: ${name}`);
        return dependencies[name];
      },
      ...globals,
    },
  );
  return exports;
}

export function loadDesktopTs(path, dependencies = {}, globals = {}) {
  return executeDesktopTs(
    readFileSync(resolve(import.meta.dirname, "../../src", path), "utf8"),
    dependencies,
    globals,
  );
}

export function loadIpcChannels() {
  const main = loadDesktopTs("shared/mainIpcChannels.ts");
  const inspector = loadDesktopTs("shared/contextInspectorIpcChannels.ts");
  return loadDesktopTs("shared/ipc.ts", {
    "./mainIpcChannels": main,
    "./contextInspectorIpcChannels": inspector,
  }).IPC_CHANNELS;
}
