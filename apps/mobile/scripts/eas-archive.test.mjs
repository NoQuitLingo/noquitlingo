import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let fixture;

beforeAll(() => {
  fixture = mkdtempSync(path.join(tmpdir(), "noquitlingo-easignore-"));
  execFileSync("git", [
    "init",
    "--bare",
    "--quiet",
    "--template=",
    path.join(fixture, "metadata"),
  ]);
  // EAS replaces all .gitignore files with .easignore. Keep metadata separate
  // so paths (including .git) are checked as strings, not existing directories.
  writeFileSync(
    path.join(fixture, ".gitignore"),
    readFileSync(new URL("../../../.easignore", import.meta.url)),
  );
});

afterAll(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
});

function ignoredPaths(paths) {
  const result = spawnSync(
    "git",
    [
      `--git-dir=${path.join(fixture, "metadata")}`,
      `--work-tree=${fixture}`,
      "-c",
      "core.excludesFile=",
      "check-ignore",
      "--no-index",
      "-z",
      "--stdin",
    ],
    { cwd: fixture, input: `${paths.join("\0")}\0`, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(result.stderr);
  }
  return result.stdout.split("\0").filter(Boolean);
}

describe("EAS source archive", () => {
  it("excludes cloned metadata, regenerated binaries and non-mobile outputs", () => {
    const outputs = [
      ".git",
      ".git/objects/pack/cache.pack",
      "packages/native/mdict-reader/target/debug/deps/cache.lib",
      "packages/native/mdict-reader/target/aarch64-linux-android/release/libnoquitlingo_mdict_reader.so",
      "apps/mobile/modules/local-dictionaries/android/build/generated/mdictJniLibs/arm64-v8a/libnoquitlingo_mdict_reader.so",
      "apps/mobile/modules/local-dictionaries/android/build/intermediates/cache.bin",
      "apps/desktop/resources/backend/noquitlingo-backend.exe",
      "apps/desktop/resources/mdict/mdict-host",
      "apps/desktop/.tmp/pyinstaller/archive.bin",
      "apps/web/storybook-static/index.html",
      "apps/mobile/android/app/build/outputs/apk/release/app-release.apk",
    ];
    expect(ignoredPaths(outputs)).toEqual(outputs);
  });

  it("excludes private environments and local agent/editor state", () => {
    const privateFiles = [
      ".env",
      ".env.s3",
      "apps/mobile/.env.production",
      ".pi/mcp.json",
      ".vscode/launch.json",
      ".codex/config.toml",
      ".gemini/settings.json",
      "apps/web/.local/capture.json",
    ];
    expect(ignoredPaths(privateFiles)).toEqual(privateFiles);
  });

  it("retains workspace installation, native compilation and bundling inputs", () => {
    expect(
      ignoredPaths([
        "package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        ".npmrc",
        "patches/expo-audio@57.0.5.patch",
        "patches/glob-compat/package.json",
        "patches/glob-compat/index.cjs",
        "apps/desktop/package.json",
        "apps/web/package.json",
        "apps/mobile/app.config.js",
        "apps/mobile/assets/icon.png",
        "apps/mobile/modules/local-dictionaries/android/build.gradle",
        "apps/mobile/modules/local-dictionaries/scripts/build_native.py",
        "apps/mobile/plugins/with-linked-dictionaries.js",
        "packages/native/mdict-reader/Cargo.toml",
        "packages/native/mdict-reader/Cargo.lock",
        "packages/native/mdict-reader/build.rs",
        "packages/native/mdict-reader/src/lib.rs",
        "packages/native/mdict-reader/vendor/mdictlib/Cargo.toml",
        "packages/native/mdict-reader/native/speex_decoder.c",
        "packages/native/mdict-reader/THIRD_PARTY_NOTICES.md",
        "packages/shared/src/index.ts",
        "packages/ui-tokens/generated/tailwind/preset.cjs",
        "packages/i18n/src/generated/catalogs/en-US.ts",
      ]),
    ).toEqual([]);
  });
});
