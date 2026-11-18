#!/usr/bin/env node

import { createRequire } from "node:module";
import { availableParallelism } from "node:os";

import {
  hasCliOption,
  parseTestOutputArgs,
  runProcess,
  summarizeJestOutput,
} from "./test-output.mjs";

const require = createRequire(import.meta.url);
const jestCli = require.resolve("jest/bin/jest");
const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));
// The package command historically supplies 50%. Preserve that half-CPU
// budget, but bound its cold-transform fan-out; explicit numeric limits remain.
const halfCpuWorkers = Math.min(
  4,
  Math.max(1, Math.floor(availableParallelism() / 2)),
);
// Jest honors the first duplicate worker flag, so remove the package default
// when the caller supplies a worker budget instead of shadowing that override.
const hasExplicitWorkerBudget =
  hasCliOption(
    args.filter((arg) => arg !== "--maxWorkers=50%"),
    "--maxWorkers",
  ) || hasCliOption(args, "-w");
const runnerArgs = args
  .filter((arg) => !hasExplicitWorkerBudget || arg !== "--maxWorkers=50%")
  .map((arg) =>
    arg === "--maxWorkers=50%" ? `--maxWorkers=${halfCpuWorkers}` : arg,
  );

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
