import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(
  resolve(here, "../src/main/managedBackend.ts"),
  "utf8",
);

assert(
  source.includes('waitForBackendReady(mode === "sidecar" ? 90 : 30)'),
  "frozen extraction/import startup needs its own budget without slowing managed dev failure",
);
assert(
  source.includes("signal: AbortSignal.timeout(2000)"),
  "a connected but unresponsive readiness endpoint must not hang startup",
);
assert(
  source.includes("managedBackendProcess.exitCode !== null") &&
    source.includes("managedBackendProcess.signalCode !== null"),
  "the cold-start budget must not delay failure after the owned process exits",
);

assert(
  source.includes(
    'const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/readyz"',
  ),
  "desktop backend readiness must default to the public /readyz endpoint",
);

assert(
  source.includes('.replace(/\\/readyz$/, "")'),
  "desktop backend base URL derivation must strip /readyz",
);

assert(
  !source.includes(
    'const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/api/performance"',
  ),
  "desktop backend readiness must not default to /api/performance",
);

// Execute the actual controller with only process/network/time boundaries
// replaced. Immediate retry pauses make the >30-probe cold-start regression
// deterministic without adding half a minute to the fast gate.
const controllerCode = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

async function checkStartup(mode, { readyAfter = 35, exitAfter = null } = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null,
    signalCode: null,
  });
  let attempts = 0;
  let starts = 0;
  let stops = 0;
  const module = { exports: {} };
  const spawn = () => {
    starts += 1;
    return child;
  };
  runInNewContext(controllerCode, {
    module,
    exports: module.exports,
    Buffer,
    AbortSignal,
    setTimeout: (callback) => queueMicrotask(callback),
    process: {
      platform: process.platform,
      env: {
        LUMORALINGO_DESKTOP_BACKEND_MODE: mode,
        LUMORALINGO_DESKTOP_BACKEND_SIDECAR_CMD: "test-owned-sidecar",
        LUMORALINGO_DESKTOP_BACKEND_CMD: "test-owned-managed",
      },
    },
    fetch: async (_url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      attempts += 1;
      if (attempts === exitAfter) child.exitCode = 1;
      return { ok: attempts > readyAfter, status: 503 };
    },
    require: (name) => {
      switch (name) {
        case "node:child_process":
          return { spawn };
        case "node:fs":
          return { existsSync: () => false };
        case "node:path":
          return path;
        case "./i18n":
          return { translateDesktopMessage: (key) => key };
        case "./ownedProcess":
          return {
            spawnOwnedSidecar: spawn,
            stopOwnedProcess: async () => {
              stops += 1;
            },
            waitForOwnedProcessCleanup: async () => {},
          };
        default:
          throw new Error(`Unexpected controller dependency: ${name}`);
      }
    },
  });
  const controller = module.exports.createManagedBackendController({
    isPackaged: true,
    logDesktop: () => {},
    getManagedBackendEnv: () => ({}),
  });
  const issue = await controller.startIfNeeded();
  return { code: issue?.code, attempts, starts, stops };
}

assert.deepEqual(await checkStartup("sidecar"), {
  code: undefined,
  attempts: 36,
  starts: 1,
  stops: 0,
});
assert.deepEqual(await checkStartup("managed"), {
  code: "backend_start_timeout",
  attempts: 30,
  starts: 1,
  stops: 1,
});
assert.deepEqual(await checkStartup("sidecar", { exitAfter: 1 }), {
  code: "backend_start_timeout",
  attempts: 1,
  starts: 1,
  stops: 1,
});
assert.deepEqual(await checkStartup("sidecar", { readyAfter: Infinity }), {
  code: "backend_start_timeout",
  attempts: 90,
  starts: 1,
  stops: 1,
});
for (const mode of ["off", "external"]) {
  assert.deepEqual(await checkStartup(mode), {
    code: undefined,
    attempts: 0,
    starts: 0,
    stops: 0,
  });
}
console.log(
  "Backend readiness: cold sidecar, managed budget, bounded failure, owner exit and remote-only modes passed.",
);
