#!/usr/bin/env node

import { createRequire } from "node:module";

import {
  buildVitestArgs,
  parseTestOutputArgs,
  runProcess,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
const vitestCli = require.resolve("vitest/vitest.mjs");
const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));

process.exitCode = await runProcess(process.execPath, [
  vitestCli,
  ...buildVitestArgs(args, verbose),
]);
