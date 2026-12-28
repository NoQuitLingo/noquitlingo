import assert from "node:assert/strict";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

const versions = loadDesktopTs(
  "../../../packages/shared/src/updates/catalog.ts",
  {
    "base64-js": {},
    "./releaseKey": {},
  },
);
function release(version, suffix) {
  return {
    tag_name: `desktop-v${version}`,
    draft: false,
    prerelease: version.includes("-beta."),
    assets: [
      { name: `noquitlingo-desktop-${version}-${suffix}`, state: "uploaded" },
    ],
  };
}

function checker(releases) {
  return loadDesktopTs(
    "main/manualReleaseCheck.ts",
    { "@noquitlingo/shared/updates": versions },
    {
      AbortSignal,
      fetch: async (url, options) => {
        assert.equal(
          url,
          "https://api.github.com/repos/NoQuitLingo/noquitlingo/releases?per_page=100",
        );
        assert.equal(options.credentials, "omit");
        assert.equal(options.redirect, "error");
        return Response.json(releases);
      },
    },
  );
}

test("manual checks select the newest published installer for this OS and channel", async () => {
  const { manualReleaseAsset, checkManualRelease } = checker([
    release("1.10.0", "mac-arm64.dmg"),
    release("1.9.0", "mac-arm64.dmg"),
    release("1.11.0-beta.2", "mac-arm64.dmg"),
    release("2.0.0", "linux-amd64.deb"),
    release("3.0.0", "win-x64.exe"),
    { ...release("4.0.0", "linux-amd64.deb"), draft: true },
    { ...release("5.0.0", "linux-amd64.deb"), tag_name: "mobile-v5.0.0" },
    release("6.0.0/other", "mac-arm64.dmg"),
  ]);
  const mac = manualReleaseAsset("darwin", "arm64");
  const linux = manualReleaseAsset("linux", "x64");
  assert.equal(manualReleaseAsset("darwin", "x64"), null);
  assert.equal(manualReleaseAsset("win32", "x64"), null);
  assert.equal(await checkManualRelease("1.9.0", mac), "1.10.0");
  assert.equal(await checkManualRelease("1.11.0-beta.1", mac), "1.11.0-beta.2");
  assert.equal(await checkManualRelease("1.0.0", linux), "2.0.0");
  assert.equal(await checkManualRelease("2.0.0", linux), null);
});

test("missing platform assets never report that the app is current", async () => {
  const { checkManualRelease } = checker([release("2.0.0", "win-x64.exe")]);
  await assert.rejects(
    checkManualRelease("1.0.0", "linux-amd64.deb"),
    /No matching/,
  );
});
