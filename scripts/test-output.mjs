import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

const ANSI_ESCAPE_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;

export function parseTestOutputArgs(argv, env = process.env) {
  let verbose = env.NOQUITLINGO_TEST_VERBOSE === "1";
  const args = [];

  for (const arg of argv) {
    // pnpm already separates script arguments. With its script shorthand, a
    // second `--` is forwarded literally and makes runners ignore file filters.
    if (arg === "--") continue;
    if (arg === "--verbose" || arg === "--output=verbose") {
      verbose = true;
      continue;
    }
    if (arg === "--concise" || arg === "--output=concise") {
      verbose = false;
      continue;
    }
    args.push(arg);
  }

  return { args, verbose };
}

export function hasCliOption(args, option) {
  return args.some((arg) => arg === option || arg.startsWith(`${option}=`));
}

export function buildVitestArgs(args, verbose) {
  const outputArgs = [...args];

  if (!hasCliOption(outputArgs, "--reporter")) {
    outputArgs.push(`--reporter=${verbose ? "verbose" : "dot"}`);
  }
  if (!hasCliOption(outputArgs, "--silent")) {
    outputArgs.push(`--silent=${verbose ? "false" : "passed-only"}`);
  }

  return outputArgs;
}

export function buildPlaywrightArgs(args, verbose) {
  const outputArgs = [...args];
  if (!hasCliOption(outputArgs, "--reporter")) {
    outputArgs.push(`--reporter=${verbose ? "list" : "dot"}`);
  }
  return outputArgs;
}

export function buildTurboArgs(args, verbose) {
  const outputArgs = [...args];
  if (!verbose && !hasCliOption(outputArgs, "--output-logs")) {
    outputArgs.push("--output-logs=errors-only");
  }
  if (!verbose && !hasCliOption(outputArgs, "--log-order")) {
    outputArgs.push("--log-order=grouped");
  }
  return outputArgs;
}

export function stripAnsi(value) {
  return value.replace(ANSI_ESCAPE_PATTERN, "");
}

export function summarizeJestOutput(output) {
  const summaryLines = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) =>
      /^(Test Suites:|Tests:|Snapshots:|Time:|Ran all test suites)/.test(line),
    );

  return summaryLines.join("\n");
}

export function summarizeNodeTestOutput(output) {
  const values = new Map();
  for (const line of stripAnsi(output).split(/\r?\n/)) {
    const match = line.match(
      /^ℹ (tests|pass|fail|cancelled|skipped|todo|duration_ms)\s+(.+)$/,
    );
    if (match) values.set(match[1], match[2]);
  }

  if (!values.has("tests")) return "";

  const counts = [
    `${values.get("pass") ?? "0"} passed`,
    `${values.get("fail") ?? "0"} failed`,
  ];
  if (values.get("skipped") !== "0") {
    counts.push(`${values.get("skipped") ?? "0"} skipped`);
  }
  if (values.get("todo") !== "0") {
    counts.push(`${values.get("todo") ?? "0"} todo`);
  }

  const duration = Number(values.get("duration_ms"));
  const durationText = Number.isFinite(duration)
    ? `\nDuration: ${formatDuration(duration)}`
    : "";
  return `Tests: ${counts.join(", ")} (${values.get("tests")} total)${durationText}`;
}

export function formatDuration(durationMs) {
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1_000).toFixed(1)}s`;
}

export async function runProcess(command, args, options = {}) {
  const {
    bufferOnSuccess = false,
    cwd = process.cwd(),
    env = process.env,
    label,
    shell = false,
    summarize,
  } = options;
  const startedAt = performance.now();

  if (bufferOnSuccess && label) process.stdout.write(`→ ${label}\n`);

  const chunks = [];
  let spawnError;
  const child = spawn(command, args, {
    cwd,
    env,
    shell,
    stdio: bufferOnSuccess ? ["inherit", "pipe", "pipe"] : "inherit",
  });

  if (bufferOnSuccess) {
    child.stdout.on("data", (chunk) => chunks.push([process.stdout, chunk]));
    child.stderr.on("data", (chunk) => chunks.push([process.stderr, chunk]));
  }

  child.on("error", (error) => {
    spawnError = error;
  });

  const result = await new Promise((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });

  const duration = formatDuration(performance.now() - startedAt);
  const exitCode = spawnError ? 1 : (result.code ?? 1);

  if (!bufferOnSuccess) return exitCode;

  const output = chunks.map(([, chunk]) => chunk.toString()).join("");
  if (exitCode !== 0) {
    process.stderr.write(`✗ ${label ?? "Command"} failed\n`);
    for (const [stream, chunk] of chunks) stream.write(chunk);
    if (spawnError) process.stderr.write(`${spawnError.stack ?? spawnError}\n`);
    if (result.signal) process.stderr.write(`Terminated by ${result.signal}\n`);
    return exitCode;
  }

  process.stdout.write(`✓ ${label ?? "Command"} (${duration})\n`);
  const summary = summarize?.(output)?.trim();
  if (summary) process.stdout.write(`${summary}\n`);
  return 0;
}
