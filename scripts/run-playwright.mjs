#!/usr/bin/env node

import { createRequire } from "node:module";

import {
  buildPlaywrightArgs,
  parseTestOutputArgs,
  runProcess,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
const playwrightCli = require.resolve("@playwright/test/cli");
const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));

process.exitCode = await runProcess(process.execPath, [
  playwrightCli,
  ...buildPlaywrightArgs(args, verbose),
]);
