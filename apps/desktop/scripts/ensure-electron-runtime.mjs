#!/usr/bin/env node

import { ensureElectronRuntime } from "./electron-runtime-lib.mjs";

try {
  ensureElectronRuntime();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
