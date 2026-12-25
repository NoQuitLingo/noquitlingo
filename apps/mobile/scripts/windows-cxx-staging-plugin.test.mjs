import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  patchAppBuildGradle,
  WINDOWS_CXX_STAGING_BLOCK,
} = require("../plugins/with-windows-cxx-staging.js");

describe("with-windows-cxx-staging", () => {
  it("adds a Windows-only short CMake staging directory", () => {
    const patched = patchAppBuildGradle("android {\n}\n");

    expect(patched).toContain("noQuitLingoWindowsHost");
    expect(patched).toContain("gradle.gradleUserHomeDir");
    expect(patched).toContain(
      'findProperty("noquitlingo.android.cxxStagingDirectory")',
    );
    expect(patched).toContain(
      'System.getenv("NOQUITLINGO_ANDROID_CXX_STAGING_DIR")',
    );
    expect(patched).toContain(
      "buildStagingDirectory = file(noQuitLingoCxxStagingDirectory)",
    );
  });

  it("is idempotent when Expo prebuild runs repeatedly", () => {
    const once = patchAppBuildGradle("android {\n}\n");
    const twice = patchAppBuildGradle(once);

    expect(twice).toBe(once);
    expect(twice.match(/@generated begin/g)).toHaveLength(1);
  });

  it("preserves CRLF in generated Gradle files", () => {
    const patched = patchAppBuildGradle("android {\r\n}\r\n");
    const generatedBlock = patched.slice(patched.indexOf("// @generated"));

    expect(generatedBlock).not.toMatch(/(?<!\r)\n/);
    expect(patched).toContain(
      WINDOWS_CXX_STAGING_BLOCK.replaceAll("\n", "\r\n"),
    );
  });
});
