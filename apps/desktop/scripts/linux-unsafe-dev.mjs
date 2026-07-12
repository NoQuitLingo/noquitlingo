#!/usr/bin/env node

import { spawn } from "node:child_process";

const printOnly = process.argv.includes("--print");

if (process.platform !== "linux") {
  console.error("dev:unsafe-linux is intentionally restricted to Linux.");
  process.exit(1);
}

console.error(`
WARNING: Chromium OS sandbox is disabled for this development session.
Only use this command with trusted local code and content.
Never use --no-sandbox for packaged, release, or production builds.
`);

const executable = process.platform === "win32" ? "electron-vite.cmd" : "electron-vite";
const args = ["dev", "--noSandbox"];

if (printOnly) {
  console.log(`${executable} ${args.join(" ")}`);
  process.exit(0);
}

const child = spawn(executable, args, {
  stdio: "inherit",
  shell: false,
  env: process.env,
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (!child.killed) {
      child.kill(signal);
    }
  });
}

child.on("error", (error) => {
  console.error(`Failed to launch electron-vite: ${error.message}`);
  process.exitCode = 1;
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exitCode = code ?? 1;
});
