import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { loadConfigFromFile } from "vite";

const run = promisify(execFile);
const options = {
  timeout: 8000,
  env: { ...process.env, CHOKIDAR_USEPOLLING: "0" },
};

let serializedWatch;
beforeAll(async () => {
  // Resolve the real configuration once, without repeating its plugin loading
  // in every isolated watcher process. Fail if serialization loses an option.
  const loaded = await loadConfigFromFile(
    { command: "serve", mode: "development" },
    fileURLToPath(new URL("../vite.config.js", import.meta.url)),
  );
  const watch = loaded.config.server.watch;
  serializedWatch = JSON.stringify(watch);
  expect(JSON.parse(serializedWatch)).toStrictEqual(watch);
});

// Use a separate Node process: fault injection must not affect Vitest's own
// Vite watcher, and an unhandled FSWatcher error must fail the child process.
it.each(["storybook-static", "playwright-report", "coverage"])(
  "ignores locked %s output while retaining source change notifications",
  async (directory) => {
    await run(
      process.execPath,
      [
        fileURLToPath(new URL("./fixtures/vite-watch.mjs", import.meta.url)),
        directory,
        "configured",
        serializedWatch,
      ],
      options,
    );
  },
  10000,
);

it("reproduces EBUSY without output exclusions", async () => {
  await expect(
    run(
      process.execPath,
      [
        fileURLToPath(new URL("./fixtures/vite-watch.mjs", import.meta.url)),
        "storybook-static",
        "control",
        serializedWatch,
      ],
      options,
    ),
  ).rejects.toThrow("EBUSY");
}, 10000);
