#!/usr/bin/env node

import { createRequire } from "node:module";

import {
  hasCliOption,
  parseTestOutputArgs,
  runProcess,
  summarizeJestOutput,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
const jestCli = require.resolve("jest/bin/jest");
const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));
const runnerArgs = [...args];

if (verbose && !hasCliOption(runnerArgs, "--verbose")) {
  runnerArgs.push("--verbose");
}

const streamsContinuously = [
  "--help",
  "--listTests",
  "--showConfig",
  "--watch",
  "--watchAll",
].some((option) => hasCliOption(runnerArgs, option));

process.exitCode = await runProcess(
  process.execPath,
  [jestCli, ...runnerArgs],
  {
    bufferOnSuccess: !verbose && !streamsContinuously,
    label: "Jest",
    summarize: summarizeJestOutput,
  },
);
