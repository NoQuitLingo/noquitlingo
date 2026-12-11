import assert from "node:assert/strict";
import test from "node:test";

import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

const windowsReleaseCheck = loadDesktopTs(
  "main/windowsReleaseCheck.ts",
  {},
  { AbortSignal },
);
const { findWindowsDesktopUpdate } = windowsReleaseCheck;

function release(version, { arch = "x64", ...fields } = {}) {
  return {
    tag_name: `desktop-v${version}`,
    draft: false,
    prerelease: false,
    assets: [
      {
        name: `lumoralingo-desktop-${version}-win-${arch}.exe`,
        state: "uploaded",
      },
    ],
    ...fields,
  };
}

test("finds the highest newer normal desktop release with a matching Windows installer", async () => {
  const pages = [
    [
      release("3.1.0", { tag_name: "android-v3.1.0-10" }),
      release("3.0.0", { draft: true }),
      release("2.9.0", { arch: "arm64" }),
      release("2.8.0", { assets: [] }),
      release("2.7.0", { prerelease: true }),
      release("1.9.0"),
    ],
    [
      release("1.10.0", { html_url: "https://untrusted.invalid" }),
      release("1.8.0"),
    ],
  ];
  const request = async (url, options) => {
    const parsed = new URL(url);
    assert.equal(
      parsed.origin + parsed.pathname,
      "https://api.github.com/repos/lumoralingo/lumoralingo/releases",
    );
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    const page = Number(parsed.searchParams.get("page"));
    const headers =
      page === 1
        ? {
            link: '<https://api.github.com/repos/lumoralingo/lumoralingo/releases?page=2>; rel="next"',
          }
        : {};
    return Response.json(pages[page - 1], { headers });
  };
  const update = await findWindowsDesktopUpdate(request, "1.7.0", "x64");
  assert.equal(update?.version, "1.10.0");
  assert.equal(
    update?.url,
    "https://github.com/lumoralingo/lumoralingo/releases/tag/desktop-v1.10.0",
  );
});

function makeUpdater(
  fetch,
  { platform = "win32", setting, response = 1 } = {},
) {
  const prompts = [];
  const openedUrls = [];
  const { createDesktopAutoUpdater } = loadDesktopTs(
    "main/autoUpdater.ts",
    {
      electron: {
        app: { getVersion: () => "1.0.0" },
        net: { fetch },
        dialog: {
          showMessageBox: async (options) => {
            prompts.push(options);
            return { response };
          },
        },
        shell: { openExternal: async (url) => openedUrls.push(url) },
      },
      "electron-updater": {
        default: {
          autoUpdater: {
            checkForUpdates: () =>
              assert.fail("Detection must not call the installer updater"),
          },
        },
      },
      "./i18n": {
        translateDesktopMessage: (key, values) =>
          values ? `${key} ${values.version}` : key,
      },
      "./windowsReleaseCheck": windowsReleaseCheck,
    },
    {
      process: {
        arch: "x64",
        platform,
        env: { LUMORALINGO_DESKTOP_AUTO_UPDATE: setting },
      },
    },
  );
  const updater = createDesktopAutoUpdater({
    isPackaged: true,
    logDesktop: () => {},
  });
  updater.setupAutoUpdater();
  return { updater, prompts, openedUrls };
}

test("offers the official release page and opens it only when chosen", async () => {
  const request = async () => Response.json([release("1.0.1")]);
  const automatic = makeUpdater(request);
  await automatic.updater.checkPublicReleasesOnStartup();
  assert.equal(
    automatic.prompts[0].message,
    "desktop:updater.releaseAvailableMessage 1.0.1",
  );
  assert.equal(automatic.openedUrls.length, 0);

  const manual = makeUpdater(request, { response: 0 });
  await manual.updater.checkForUpdatesFromMenu();
  assert.deepEqual(manual.openedUrls, [
    "https://github.com/lumoralingo/lumoralingo/releases/tag/desktop-v1.0.1",
  ]);
});

test("the installed version is not an update and overlapping checks share one request", async () => {
  let requests = 0;
  const { updater, prompts } = makeUpdater(async () => {
    requests++;
    return Response.json([release("1.0.0")]);
  });
  await Promise.all([
    updater.checkPublicReleasesOnStartup(),
    updater.checkForUpdatesFromMenu(),
  ]);
  assert.equal(requests, 1);
  assert.deepEqual(
    prompts.map(({ title }) => title),
    ["desktop:updater.upToDateTitle"],
  );
});

test("a private or unavailable feed stays quiet at startup and is not up to date", async () => {
  const { updater, prompts } = makeUpdater(
    async () => new Response(null, { status: 404 }),
  );
  await updater.checkPublicReleasesOnStartup();
  assert.equal(prompts.length, 0);
  await updater.checkForUpdatesFromMenu();
  assert.equal(prompts[0].title, "desktop:updater.checkFailedTitle");
});

test("disabled checks and non-Windows builds do not contact GitHub", async () => {
  let requests = 0;
  const request = async () => {
    requests++;
    return Response.json([]);
  };
  for (const options of [{ setting: "false" }, { platform: "linux" }]) {
    const { updater, prompts } = makeUpdater(request, options);
    await updater.checkPublicReleasesOnStartup();
    await updater.checkForUpdatesFromMenu();
    assert.deepEqual(
      prompts.map(({ title }) => title),
      ["desktop:updater.unavailableTitle"],
    );
  }
  assert.equal(requests, 0);
});
