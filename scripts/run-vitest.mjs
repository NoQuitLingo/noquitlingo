#!/usr/bin/env node

import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import {
  buildVitestArgs,
  parseTestOutputArgs,
  runProcess,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
// Vitest 4 no longer exports the CLI subpath; resolve its declared binary instead.
const vitestPackagePath = require.resolve("vitest/package.json");
const vitestCli = resolve(
  dirname(vitestPackagePath),
  require(vitestPackagePath).bin.vitest,
);
const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));

process.exitCode = await runProcess(process.execPath, [
  vitestCli,
  ...buildVitestArgs(args, verbose),
]);
