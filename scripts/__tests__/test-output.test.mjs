import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildPlaywrightArgs,
  buildTurboArgs,
  buildVitestArgs,
  parseTestOutputArgs,
  summarizeJestOutput,
  summarizeNodeTestOutput,
} from "../test-output.mjs";

test("normalizes pnpm separators and concise or verbose flags", () => {
  assert.deepEqual(
    parseTestOutputArgs(["run", "--", "src/example.test.ts", "--verbose"], {}),
    {
      args: ["run", "src/example.test.ts"],
      verbose: true,
    },
  );
  assert.deepEqual(
    parseTestOutputArgs(["--concise", "src/example.test.ts"], {
      NOQUITLINGO_TEST_VERBOSE: "1",
    }),
    {
      args: ["src/example.test.ts"],
      verbose: false,
    },
  );
});

test("uses concise Vitest output without hiding failed-test logs", () => {
  assert.deepEqual(buildVitestArgs(["run", "src/example.test.ts"], false), [
    "run",
    "src/example.test.ts",
    "--reporter=dot",
    "--silent=passed-only",
  ]);
  assert.deepEqual(buildVitestArgs(["run"], true), [
    "run",
    "--reporter=verbose",
    "--silent=false",
  ]);
});

test("starts the installed Vitest CLI from a workspace package", () => {
  const output = execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../run-vitest.mjs", import.meta.url)), "--version"],
    {
      cwd: fileURLToPath(new URL("../../packages/i18n/", import.meta.url)),
      encoding: "utf8",
    },
  );
  assert.match(output, /vitest\/\d+\.\d+\.\d+/);
});

test("preserves explicit native reporter controls", () => {
  assert.deepEqual(
    buildVitestArgs(["run", "--reporter=json", "--silent=false"], false),
    ["run", "--reporter=json", "--silent=false"],
  );
  assert.deepEqual(buildPlaywrightArgs(["test", "--reporter=html"], false), [
    "test",
    "--reporter=html",
  ]);
});

test("limits Turbo to failed task logs only in concise mode", () => {
  assert.deepEqual(buildTurboArgs(["test"], false), [
    "test",
    "--output-logs=errors-only",
    "--log-order=grouped",
  ]);
  assert.deepEqual(buildTurboArgs(["test"], true), ["test"]);
});

test("workspace test scripts use the concise wrappers", async () => {
  const readPackage = async (relativePath) =>
    JSON.parse(await readFile(new URL(relativePath, import.meta.url), "utf8"));
  const [root, web, mobile, api, shared, tokens, i18n] = await Promise.all([
    readPackage("../../package.json"),
    readPackage("../../apps/web/package.json"),
    readPackage("../../apps/mobile/package.json"),
    readPackage("../../packages/api/package.json"),
    readPackage("../../packages/shared/package.json"),
    readPackage("../../packages/ui-tokens/package.json"),
    readPackage("../../packages/i18n/package.json"),
  ]);

  assert.equal(root.scripts.test, "node scripts/run-turbo-tests.mjs");
  assert.equal(root.scripts["test:ci"], "node scripts/run-test-ci.mjs");
  assert.match(web.scripts.test, /run-vitest\.mjs run$/);
  assert.match(web.scripts["test:ui"], /run-vitest\.mjs run --config/);
  assert.match(web.scripts["test:e2e"], /run-playwright\.mjs test$/);
  assert.match(mobile.scripts.test, /run-vitest\.mjs run$/);
  assert.match(mobile.scripts["test:jest"], /run-jest\.mjs/);
  assert.match(mobile.scripts["test:jest"], /--maxWorkers=50%/);
  assert.match(mobile.scripts["test:jest"], /--workerThreads/);
  assert.match(api.scripts.test, /run-vitest\.mjs run$/);
  assert.match(shared.scripts.test, /run-vitest\.mjs run$/);
  assert.equal(tokens.scripts.test, tokens.scripts["test:tokens"]);
  assert.match(tokens.scripts["test:tokens"], /run-node-tests\.mjs/);
  assert.match(tokens.scripts.lint, /check-color-usage\.mjs/);
  assert.doesNotMatch(tokens.scripts.lint, /pnpm run/);
  assert.doesNotMatch(i18n.scripts.lint, /pnpm run/);
});

test("extracts Jest and Node summaries from successful output", () => {
  assert.equal(
    summarizeJestOutput(
      `PASS example.test.ts\nTest Suites: 1 passed, 1 total\nTests:       3 passed, 3 total\nSnapshots:   0 total\nTime:        1.25 s\nRan all test suites.`,
    ),
    "Test Suites: 1 passed, 1 total\nTests:       3 passed, 3 total\nSnapshots:   0 total\nTime:        1.25 s\nRan all test suites.",
  );
  assert.equal(
    summarizeNodeTestOutput(
      `ℹ tests 3\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0\nℹ duration_ms 1250`,
    ),
    "Tests: 2 passed, 0 failed, 1 skipped (3 total)\nDuration: 1.3s",
  );
});
