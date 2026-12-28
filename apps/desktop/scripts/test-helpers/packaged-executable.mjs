import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const release = resolve(import.meta.dirname, "../../release");

export function packagedExecutable({ recovery = false } = {}) {
  const windows = process.platform === "win32";
  const mac = process.platform === "darwin";
  let executable = recovery && process.env.NOQUITLINGO_RECOVERY_TEST_EXECUTABLE;
  if (!windows) executable ||= process.env.NOQUITLINGO_PACKAGED_TEST_EXECUTABLE;
  if (!executable && mac) {
    executable = join(
      release,
      process.arch === "arm64" ? "mac-arm64" : "mac",
      "NoQuitLingo.app/Contents/MacOS/NoQuitLingo",
    );
  }
  if (!executable && process.platform === "linux") {
    executable = join(release, "linux-unpacked/noquitlingo");
  }
  if (!executable && windows && !recovery) {
    executable = join(release, "win-unpacked/NoQuitLingo.exe");
  }
  assert(
    executable,
    "Local recovery needs a sidecar build. Standard Windows packages are connected-only; set NOQUITLINGO_RECOVERY_TEST_EXECUTABLE to test a custom build.",
  );
  executable = resolve(executable);
  assert(existsSync(executable), `Missing packaged executable: ${executable}`);
  if (!windows || recovery) {
    const backend = join(
      dirname(executable),
      mac ? "../Resources" : "resources",
      "backend",
    );
    for (const name of [
      "noquitlingo-backend",
      "noquitlingo-dictionary-service",
    ]) {
      const helper = join(backend, windows ? `${name}.exe` : name);
      assert(existsSync(helper), `Missing frozen sidecar: ${helper}`);
    }
  }
  return executable;
}
