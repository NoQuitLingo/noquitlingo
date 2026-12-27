import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  NAVIGATION_ICON_PARTS,
  NAVIGATION_ICON_DURATION,
  getNavigationIconFrame,
} from "../../../../../packages/shared/src/navigationIconMotion.ts";

const source = new URL(
  "../../../../../packages/shared/src/navigationIconMotion.ts",
  import.meta.url,
);
const output = new URL(
  "../assets/navigation-icon-motion.json",
  import.meta.url,
);
const sampleRate = 120;
const icons = Object.fromEntries(
  ["home", "library", "podcast", "review", "stats"].map((id) => {
    const duration = NAVIGATION_ICON_DURATION[id];
    const parts = NAVIGATION_ICON_PARTS[id];
    const count = Math.ceil((duration * sampleRate) / 1000);
    const frames = Array.from({ length: count + 1 }, (_, index) => {
      const elapsedMs = Math.min(duration, (index * 1000) / sampleRate);
      return {
        elapsedMs,
        parts: parts.map((_, part) =>
          getNavigationIconFrame(id, part, elapsedMs),
        ),
      };
    });
    return [id, { duration, parts, frames }];
  }),
);
// ARM64/x64 Math.cos may differ by one ULP. Six decimal places are far below
// a physical pixel and keep generated assets reproducible on both hosts.
const round = (value) => Number(value.toFixed(6));
const result =
  JSON.stringify(
    {
      version: 1,
      sampleRate,
      viewBox: [0, 0, 24, 24],
      sourceSha256: createHash("sha256")
        .update(readFileSync(source))
        .digest("hex"),
      icons,
    },
    (key, value) => {
      if (typeof value === "number") return round(value);
      if (key === "d") {
        return value.replace(/[-+]?(?:\d*\.?\d+)(?:[eE][-+]?\d+)?/g, (n) =>
          String(round(Number(n))),
        );
      }
      return value;
    },
  ) + "\n";
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== result)
    throw new Error(
      "Regenerate native icon frames: node --experimental-strip-types apps/mobile/modules/noquitlingo-tab-icons/scripts/generate-icon-motion.mjs",
    );
} else {
  mkdirSync(new URL("../assets/", import.meta.url), { recursive: true });
  writeFileSync(output, result);
}
console.log(
  `Native icon frames ${process.argv.includes("--check") ? "verified" : "generated"}: ${fileURLToPath(output)}`,
);
