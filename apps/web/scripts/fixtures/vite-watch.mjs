import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { createServer, loadConfigFromFile } from "vite";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// execFile includes this bounded phase trace only when the child fails. It
// distinguishes import/startup, watcher work and teardown without private paths.
const phase = (name) =>
  process.stderr.write(
    `[watch-fixture] ${name} ${Math.round(process.uptime() * 1000)}ms\n`,
  );
phase("fixture-start");
process.once("beforeExit", () => phase("natural-exit"));

const directory = process.argv[2];
const control = process.argv[3] === "control";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "noquitlingo-vite-watch-"));
const output = path.join(root, directory, "favicon.svg");
const source = path.join(root, "src", "example.js");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.mkdirSync(path.dirname(source), { recursive: true });
fs.writeFileSync(output, "<svg />");
fs.writeFileSync(source, "export default 1;");
// The suite passes losslessly serialized real options. Keep the ordinary
// config-loading path for standalone diagnosis of this fixture.
const watch = process.argv[4]
  ? JSON.parse(process.argv[4])
  : (
      await loadConfigFromFile(
        { command: "serve", mode: "development" },
        fileURLToPath(new URL("../../vite.config.js", import.meta.url)),
      )
    ).config.server.watch;
const originalWatch = fs.watch;
let sourceWatched = false;
fs.watch = (file, ...args) => {
  if (path.resolve(String(file)) === output) {
    throw Object.assign(
      new Error(`EBUSY: resource busy or locked, watch '${output}'`),
      {
        code: "EBUSY",
        syscall: "watch",
        path: output,
      },
    );
  }

  const watcher = originalWatch(file, ...args);
  if (path.resolve(String(file)) === source) sourceWatched = true;
  return watcher;
};
const errors = [];
let ready;
let server;
try {
  server = await createServer({
    configFile: false,
    root: root.replaceAll("\\", "/"),
    logLevel: "silent",
    plugins: [
      {
        name: "capture-watcher-readiness",
        configureServer(devServer) {
          // Attach before createServer finishes initializing: a small tree can
          // finish crawling before its promise resolves.
          devServer.watcher.on("error", (error) => errors.push(error));
          ready = once(devServer.watcher, "ready", {
            signal: AbortSignal.timeout(2000),
          });
        },
      },
    ],
    server: {
      middlewareMode: true,
      watch: {
        ...(control ? {} : watch),
        // Exercise the Node native-watch path on every host, including macOS.
        useFsEvents: false,
      },
    },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  await ready;
  phase("watcher-ready");
  // Vite adds env/config paths while the initial crawl is in flight. The
  // source watch can register before the output watch; the control must reach
  // its injected error, not pass through this fixture before it is attempted.
  const deadline = Date.now() + 2000;
  while (
    !sourceWatched ||
    (control &&
      !errors.some((error) => error.code === "EBUSY" && error.path === output))
  ) {
    // Do not name the expected error here: the parent must distinguish a
    // missing observation from the actual injected filesystem failure.
    assert.ok(
      Date.now() < deadline,
      "required watcher observation was not reached",
    );
    await delay(10);
  }

  assert.deepEqual(
    errors.map((error) => `${error.code}: ${error.path}`),
    [],
  );

  const changed = once(server.watcher, "change", {
    signal: AbortSignal.timeout(2000),
  });
  fs.writeFileSync(source, "export default 2;");
  assert.equal(path.resolve((await changed)[0]), source);
  phase("source-change");
} finally {
  phase("close-start");
  await server?.close();
  phase("close-finished");
  fs.watch = originalWatch;
  fs.rmSync(root, { recursive: true, force: true });
  phase("cleanup-finished");
}
