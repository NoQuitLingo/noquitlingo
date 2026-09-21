import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const run = promisify(execFile);
const options = {
  timeout: 8000,
  env: { ...process.env, CHOKIDAR_USEPOLLING: "0" },
};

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
      ],
      options,
    ),
  ).rejects.toThrow("EBUSY");
}, 10000);
