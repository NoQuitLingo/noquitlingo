#!/usr/bin/env node

import { createRequire } from "node:module";

import {
  buildTurboArgs,
  parseTestOutputArgs,
  runProcess,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
const turboCli = require.resolve("turbo/bin/turbo");
const parsed = parseTestOutputArgs(process.argv.slice(2));
const fullIndex = parsed.args.indexOf("--full");
const full = fullIndex !== -1;
if (full) parsed.args.splice(fullIndex, 1);

if (parsed.args.includes("--help")) {
  console.log(
    `Usage: pnpm test:ci [--verbose]\n       pnpm test:ci:full [--verbose]\n\nConcise output is the default. Failed commands always replay their complete output.`,
  );
  process.exit(0);
}
if (parsed.args.length > 0) {
  console.error(`Unknown test:ci argument: ${parsed.args[0]}`);
  process.exit(2);
}

const env = {
  ...process.env,
  LUMORA_TEST_VERBOSE: parsed.verbose ? "1" : "0",
};
const pnpm = resolvePnpmInvocation();

if (!parsed.verbose) {
  console.log("test:ci: concise output (use --verbose for passing logs)");
}

let exitCode = await runProcess(
  process.execPath,
  ["--test", "scripts/__tests__/test-output.test.mjs"],
  {
    bufferOnSuccess: !parsed.verbose,
    env,
    label: "Test-output tooling",
  },
);

if (exitCode === 0) {
  exitCode = await runProcess(
    pnpm.command,
    [...pnpm.prefix, "lint:design-system"],
    {
      bufferOnSuccess: !parsed.verbose,
      env,
      label: "Design-system guards",
      shell: pnpm.shell,
    },
  );
}

if (exitCode === 0) {
  exitCode = await runProcess(pnpm.command, [...pnpm.prefix, "lint:i18n"], {
    bufferOnSuccess: !parsed.verbose,
    env,
    label: "Internationalization guards",
    shell: pnpm.shell,
  });
}

if (exitCode === 0) {
  const turboArgs = buildTurboArgs(
    [
      "run",
      "test",
      "test:ui",
      "test:jest",
      "typecheck",
      "lint",
      "--filter=@lumoralingo/web",
      "--filter=@lumoralingo/mobile",
      "--concurrency=1",
    ],
    parsed.verbose,
  );
  exitCode = await runProcess(process.execPath, [turboCli, ...turboArgs], {
    env,
  });
}

if (exitCode === 0 && full) {
  exitCode = await runProcess(
    pnpm.command,
    [...pnpm.prefix, "--filter", "@lumoralingo/web", "test:e2e"],
    { env, shell: pnpm.shell },
  );
}

process.exitCode = exitCode;

function resolvePnpmInvocation() {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && /\.(?:c?js|mjs)$/i.test(npmExecPath)) {
    return {
      command: process.execPath,
      prefix: [npmExecPath],
      shell: false,
    };
  }

  return {
    command: process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    prefix: [],
    shell: process.platform === "win32",
  };
}
