#!/usr/bin/env node

import {
  hasCliOption,
  parseTestOutputArgs,
  runProcess,
  summarizeNodeTestOutput,
} from "./test-output.mjs";

const { args, verbose } = parseTestOutputArgs(process.argv.slice(2));
const runnerArgs = ["--test"];

if (!hasCliOption(args, "--test-reporter")) {
  runnerArgs.push("--test-reporter=spec");
}
runnerArgs.push(...args);

const streamsContinuously = ["--help", "--watch"].some((option) =>
  hasCliOption(runnerArgs, option),
);

process.exitCode = await runProcess(process.execPath, runnerArgs, {
  bufferOnSuccess: !verbose && !streamsContinuously,
  label: "Node tests",
  summarize: summarizeNodeTestOutput,
});
