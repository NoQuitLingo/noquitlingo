import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(here, "../src/main/localMediaProtocol.ts");
const source = readFileSync(sourcePath, "utf8");

assert(
  source.includes("lumoralingo-media"),
  "local media protocol must use the lumoralingo-media scheme",
);

assert(
  source.includes("createDesktopLocalMediaUrl"),
  "local media protocol must expose tokenized URL creation",
);

assert(
  source.includes("Range") && source.includes("Content-Range"),
  "local media protocol must support byte range responses for audio seeking",
);

assert(
  !source.includes("dataBase64"),
  "local media protocol must not base64 encode audio files",
);
