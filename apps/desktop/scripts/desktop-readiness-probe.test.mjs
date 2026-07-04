import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(
  resolve(here, "../src/main/managedBackend.ts"),
  "utf8",
);

assert(
  source.includes(
    'const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/readyz"',
  ),
  "desktop backend readiness must default to the public /readyz endpoint",
);

assert(
  source.includes(".replace(/\\/readyz$/, \"\")"),
  "desktop backend base URL derivation must strip /readyz",
);

assert(
  !source.includes(
    'const DEFAULT_BACKEND_HEALTH_URL = "http://127.0.0.1:8000/api/performance"',
  ),
  "desktop backend readiness must not default to /api/performance",
);
