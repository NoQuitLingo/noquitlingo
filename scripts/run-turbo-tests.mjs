#!/usr/bin/env node

import { createRequire } from "node:module";

import {
  buildTurboArgs,
  parseTestOutputArgs,
  runProcess,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
const turboCli = require.resolve("turbo/bin/turbo");
const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));
const env = {
  ...process.env,
  NOQUITLINGO_TEST_VERBOSE: verbose ? "1" : "0",
};

process.exitCode = await runProcess(
  process.execPath,
  [turboCli, ...buildTurboArgs(["test", ...args], verbose)],
  { env },
);
