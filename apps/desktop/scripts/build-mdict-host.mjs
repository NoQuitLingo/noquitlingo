import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const native = join(repo, "packages/native/mdict-reader");
// Native build is explicit; never download corpora or mutate a default toolchain.
const result = spawnSync(
  "cargo",
  [
    "+1.98.1",
    "build",
    "--locked",
    "--release",
    "--bins",
    "--manifest-path",
    join(native, "Cargo.toml"),
  ],
  { stdio: "inherit" },
);
if (result.status !== 0) process.exit(result.status || 1);
const name = "mdict-host" + (process.platform === "win32" ? ".exe" : "");
const destination = join(
  repo,
  "apps/desktop/resources/mdict",
  process.platform,
  process.arch,
  name,
);
mkdirSync(dirname(destination), { recursive: true });
copyFileSync(join(native, "target/release", name), destination);
if (process.platform !== "win32") chmodSync(destination, 0o755);
copyFileSync(
  join(native, "THIRD_PARTY_NOTICES.md"),
  join(dirname(destination), "THIRD_PARTY_NOTICES.md"),
);
copyFileSync(
  join(repo, "packages/shared/src/localDictionaries/presentation/bridge.js"),
  join(repo, "apps/desktop/resources/mdict/bridge.js"),
);
copyFileSync(
  join(repo, "packages/shared/src/localDictionaries/presentation/THIRD_PARTY_NOTICES.md"),
  join(repo, "apps/desktop/resources/mdict/PRESENTATION_NOTICES.md"),
);
console.log(
  `Built native dictionary host: ${process.platform}/${process.arch}`,
);
