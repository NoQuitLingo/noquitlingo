#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BASE_REF = "origin/dev";
const TEMP_COMMIT_SUBJECT = "chore(argent): temporary test environment";
const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), "..");

function commandText(command, args) {
  return [command, ...args].join(" ");
}

function run(command, args, { cwd = repoRoot } = {}) {
  console.log(`> ${commandText(command, args)}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${commandText(command, args)} failed with exit code ${result.status}`,
    );
  }
}

function runArgentInit(worktreePath) {
  const args = ["dlx", "@swmansion/argent@latest", "init", "--local", "--yes"];

  if (process.platform === "win32") {
    run(
      process.env.ComSpec ?? "cmd.exe",
      ["/d", "/s", "/c", `pnpm ${args.join(" ")}`],
      { cwd: worktreePath },
    );
    return;
  }

  run("pnpm", args, { cwd: worktreePath });
}

function capture(command, args, { cwd = repoRoot, input, timeout } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    input,
    timeout,
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const detail = [result.stderr, result.stdout]
      .map((value) => value?.trim())
      .filter(Boolean)
      .join("\n");
    throw new Error(
      `${commandText(command, args)} failed with exit code ${result.status}${detail ? `:\n${detail}` : ""}`,
    );
  }

  return result.stdout.trim();
}

function refExists(ref) {
  const result = spawnSync("git", ["show-ref", "--verify", "--quiet", ref], {
    cwd: repoRoot,
    windowsHide: true,
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`Unable to inspect Git ref ${ref}.`);
  }

  return result.status === 0;
}

function printHelp() {
  console.log(`Usage:
  pnpm argent:worktree -- <feature-branch>

Example:
  pnpm argent:worktree -- fix/reading-pagination

Creates a sibling Git worktree from ${BASE_REF}, initializes project-local Argent,
and records the generated setup as one temporary commit. Open Pi manually in the
printed directory. Before opening a PR to dev, drop the temporary commit using the
exact command printed by this script.`);
}

function parseBranchName() {
  const args = process.argv.slice(2);
  if (args[0] === "--") {
    args.shift();
  }

  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    printHelp();
    return null;
  }

  if (args.length !== 1) {
    printHelp();
    throw new Error("Provide exactly one feature branch name.");
  }

  const branchName = args[0];
  capture("git", ["check-ref-format", "--branch", branchName]);
  return branchName;
}

function deriveWorktreePath(branchName) {
  const slug = branchName
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slug) {
    throw new Error("The feature branch name does not produce a usable path.");
  }

  return resolve(dirname(repoRoot), `${basename(repoRoot)}-argent-${slug}`);
}

function makeArgentEager(worktreePath) {
  const configPath = resolve(worktreePath, ".mcp.json");
  if (!existsSync(configPath)) {
    throw new Error(
      `Argent did not generate ${configPath}; cannot enable eager startup.`,
    );
  }

  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Unable to parse ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const server = config?.mcpServers?.argent;
  if (server === null || typeof server !== "object" || Array.isArray(server)) {
    throw new Error(
      `Argent did not generate mcpServers.argent in ${configPath}.`,
    );
  }

  server.lifecycle = "eager";
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return server;
}

function verifyArgentHandshake(worktreePath, server) {
  if (typeof server.command !== "string" || server.command.length === 0) {
    throw new Error("The generated Argent MCP command is missing.");
  }
  if (
    server.args !== undefined &&
    (!Array.isArray(server.args) ||
      server.args.some((value) => typeof value !== "string"))
  ) {
    throw new Error("The generated Argent MCP arguments are invalid.");
  }

  const request = `${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "argent-worktree-probe", version: "1.0.0" },
    },
  })}\n`;

  const output = capture(server.command, server.args ?? [], {
    cwd: worktreePath,
    input: request,
    timeout: 20_000,
  });
  const response = output
    .split(/\r?\n/)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .find((value) => value?.id === 1);

  if (response?.result?.serverInfo?.name !== "argent") {
    throw new Error("Argent MCP did not return a valid initialize response.");
  }

  console.log(
    `Argent MCP handshake succeeded (${response.result.serverInfo.version}).`,
  );
}

function printReady({ branchName, worktreePath, environmentCommit }) {
  console.log(`
Argent worktree ready.

Directory:
  ${worktreePath}

Open Pi manually:
  cd "${worktreePath}"
  pi

Temporary environment commit:
  ${environmentCommit}

Before opening a PR to dev, keep solution changes in later commits, then drop the
Argent environment commit and replay only the solution commits onto latest dev:
  git fetch origin dev
  git rebase --onto origin/dev ${environmentCommit}

Verify the PR diff contains no Argent-generated setup, then push ${branchName} and
open the PR with base branch dev.`);
}

function main() {
  const branchName = parseBranchName();
  if (branchName === null) {
    return;
  }

  const branchRef = `refs/heads/${branchName}`;
  if (refExists(branchRef)) {
    throw new Error(`Local branch ${branchName} already exists.`);
  }

  const worktreePath = deriveWorktreePath(branchName);
  if (existsSync(worktreePath)) {
    throw new Error(`Worktree path already exists: ${worktreePath}`);
  }

  run("git", ["fetch", "origin", "dev"]);
  capture("git", ["rev-parse", "--verify", `${BASE_REF}^{commit}`]);
  run("git", [
    "worktree",
    "add",
    "--no-track",
    "-b",
    branchName,
    worktreePath,
    BASE_REF,
  ]);

  try {
    runArgentInit(worktreePath);

    const server = makeArgentEager(worktreePath);
    verifyArgentHandshake(worktreePath, server);

    const generatedStatus = capture("git", ["status", "--short"], {
      cwd: worktreePath,
    });
    if (!generatedStatus) {
      throw new Error(
        "Argent initialization did not change any project files.",
      );
    }

    console.log(`Generated Argent environment:\n${generatedStatus}`);
    run("git", ["add", "--all"], { cwd: worktreePath });
    run("git", ["commit", "--no-verify", "-m", TEMP_COMMIT_SUBJECT], {
      cwd: worktreePath,
    });

    const environmentCommit = capture("git", ["rev-parse", "HEAD"], {
      cwd: worktreePath,
    });
    printReady({ branchName, worktreePath, environmentCommit });
  } catch (error) {
    console.error(
      `\nArgent setup stopped. Inspect the retained worktree:\n  ${worktreePath}`,
    );
    throw error;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
