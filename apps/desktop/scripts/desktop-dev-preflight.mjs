#!/usr/bin/env node

import { evaluateDesktopDevPreflight } from "./desktop-dev-preflight-lib.mjs";
import { ensureElectronRuntime } from "./electron-runtime-lib.mjs";
import { collectSandboxReport } from "./linux-sandbox-lib.mjs";

try {
  const runtime = ensureElectronRuntime();
  if (process.platform !== "linux") {
    process.exit(0);
  }

  const report = collectSandboxReport({
    electronBinary: runtime.executablePath,
  });
  const preflight = evaluateDesktopDevPreflight(report);
  if (preflight.messages.length > 0) {
    const print = preflight.level === "warning" ? console.warn : console.error;
    print(`\n${preflight.messages.join("\n")}\n`);
  }
  if (!preflight.allowLaunch) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
