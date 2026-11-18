import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const packagePath = require.resolve("expo-file-system/package.json");
const { version } = JSON.parse(readFileSync(packagePath, "utf8")) as {
  version: string;
};
const nativePath =
  "android/src/main/java/expo/modules/filesystem/FileSystemFileHandle.kt";

// Wiring guard only. Descriptor lifetime under GC requires an Android runtime;
// a JavaScript FileHandle mock cannot establish native ownership.
describe("Expo Android file-handle ownership patch", () => {
  it("pins the patch to the installed native package", () => {
    const patchName = `expo-file-system@${version}`;
    const workspace = readFileSync(
      resolve(process.cwd(), "../../pnpm-workspace.yaml"),
      "utf8",
    );
    expect(workspace).toContain(`${patchName}: patches/${patchName}.patch`);
    const patch = readFileSync(
      resolve(process.cwd(), `../../patches/${patchName}.patch`),
      "utf8",
    );
    expect(patch).toContain(`diff --git a/${nativePath} b/${nativePath}`);
    expect(patch).toContain("ParcelFileDescriptor.AutoCloseInputStream(pfd)");
    expect(patch).toContain("ParcelFileDescriptor.AutoCloseOutputStream(pfd)");
  });

  it("builds the patched Android module rather than its unpatched Maven artifact", () => {
    const app = JSON.parse(
      readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
    );
    expect(app.expo.autolinking.android.buildFromSource).toContain(
      "expo-file-system",
    );
  });

  it("installs streams that retain and close the descriptor owner", () => {
    const native = readFileSync(
      resolve(dirname(packagePath), nativePath),
      "utf8",
    );
    expect(native).toContain(
      "ParcelFileDescriptor.AutoCloseInputStream(pfd).channel",
    );
    expect(native).toContain(
      "ParcelFileDescriptor.AutoCloseOutputStream(pfd).channel",
    );
    expect(native).not.toContain("FileInputStream(pfd.fileDescriptor)");
    expect(native).not.toContain("FileOutputStream(pfd.fileDescriptor)");
    expect(native).toContain("fileChannel.close()");
  });
});
