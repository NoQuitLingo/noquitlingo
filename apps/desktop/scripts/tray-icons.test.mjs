import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import ts from "typescript";
import {
  iconsDir,
  renderTrayImages,
  windowsIconSizes,
  withTrayIconFixture,
} from "./generate-tray-icons.mjs";

const managerSource = await readFile(
  resolve(import.meta.dirname, "../src/main/trayManager.ts"),
  "utf8",
);
const compiledManager = ts.transpileModule(managerSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;

function readIcoFrames(buffer) {
  assert.equal(buffer.readUInt16LE(0), 0);
  assert.equal(buffer.readUInt16LE(2), 1, "Windows tray asset must be an ICO");
  const count = buffer.readUInt16LE(4);
  assert.equal(count, windowsIconSizes.length);
  let expectedOffset = 6 + count * 16;
  return windowsIconSizes.map((size, index) => {
    const entry = 6 + index * 16;
    assert.equal(buffer[entry] || 256, size);
    assert.equal(buffer[entry + 1] || 256, size);
    assert.equal(buffer.readUInt16LE(entry + 4), 1);
    assert.equal(buffer.readUInt16LE(entry + 6), 32);
    const length = buffer.readUInt32LE(entry + 8);
    const offset = buffer.readUInt32LE(entry + 12);
    assert.equal(offset, expectedOffset, "ICO frames must not overlap");
    expectedOffset += length;
    const png = buffer.subarray(offset, expectedOffset);
    assert.equal(png.length, length);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    if (index === count - 1) assert.equal(expectedOffset, buffer.length);
    return [`windows-${size}`, png];
  });
}

await withTrayIconFixture(async ({ electronApp, page }) => {
  const reference = await renderTrayImages(page);
  const ico = await readFile(join(iconsDir, "tray-icon-win.ico"));
  const assets = new Map(readIcoFrames(ico));
  assert.deepEqual(
    await readFile(join(iconsDir, "tray-icon-win.png")),
    assets.get("windows-64"),
    "the Windows PNG fallback must stay in sync with the 64px ICO frame",
  );
  for (const name of ["tray-iconTemplate.png", "tray-iconTemplate@2x.png"]) {
    assets.set(name, await readFile(join(iconsDir, name)));
  }
  for (const [name, png] of assets) {
    // Compare decoded pixels, not PNG compression/metadata. This catches stale
    // artwork and the light/dark ringing caused by resizing a larger PNG.
    const matches = await electronApp.evaluate(
      ({ nativeImage }, images) => {
        const actual = nativeImage.createFromBuffer(
          Buffer.from(images.actual, "base64"),
        );
        const expected = nativeImage.createFromBuffer(
          Buffer.from(images.expected, "base64"),
        );
        return (
          !actual.isEmpty() && actual.toBitmap().equals(expected.toBitmap())
        );
      },
      {
        actual: png.toString("base64"),
        expected: reference.get(name).toString("base64"),
      },
    );
    assert.equal(
      matches,
      true,
      `${name} must be rendered directly from its SVG at final size; run icons:generate`,
    );
    if (name.startsWith("windows-")) {
      const edges = await page.evaluate(async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = image.width;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const last = image.width - 1;
        const middle = Math.floor(image.width / 2);
        return [
          [0, middle],
          [last, middle],
          [middle, 0],
          [middle, last],
        ].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
      }, png.toString("base64"));
      for (const edge of edges) {
        assert.deepEqual(
          edge,
          [247, 247, 245, 255],
          `${name}: the straight tile perimeter must be solid fill, not a blurry tinted outline`,
        );
      }
    }
  }

  async function runManager(platform, { missing = [], disabled = false } = {}) {
    return electronApp.evaluate(
      ({ nativeImage, Tray }, options) => {
        const { runInNewContext } = process.getBuiltinModule("node:vm");
        const { existsSync } = process.getBuiltinModule("node:fs");
        const { join } = process.getBuiltinModule("node:path");
        const loaded = [];
        const images = new Map();
        let captured;
        let createCount = 0;
        let screenRequests = 0;
        let menuCount = 0;
        let showCount = 0;
        let doubleClick;
        const exports = {};
        runInNewContext(options.source, {
          exports,
          process: { platform: options.platform, execPath: process.execPath },
          require(name) {
            if (name === "electron")
              return {
                nativeImage,
                screen: {
                  getCursorScreenPoint: () => ({ x: 0, y: 0 }),
                  getDisplayNearestPoint: () => {
                    screenRequests++;
                    return { scaleFactor: 1.5 };
                  },
                },
                Menu: { buildFromTemplate: (items) => items },
                Tray: class {
                  constructor(icon) {
                    captured = icon;
                    createCount++;
                  }
                  setToolTip() {}
                  setContextMenu() {
                    menuCount++;
                  }
                  on(event, handler) {
                    if (event === "double-click") doubleClick = handler;
                  }
                },
              };
            if (name === "./trayMenu")
              return { buildTrayMenuTemplate: () => [] };
            if (name === "./i18n") return { translateDesktopMessage: () => "" };
            throw new Error(`Unexpected tray manager import: ${name}`);
          },
        });
        const manager = exports.createTrayManager({
          shouldEnableTray: () => !options.disabled,
          loadDesktopIcon(name) {
            loaded.push(name);
            const path = join(options.iconsDir, name);
            if (
              options.missing.includes(name) ||
              options.missing.includes("*") ||
              !existsSync(path)
            )
              return null;
            // ICO loading is Windows-only. Other hosts still exercise Windows
            // manager policy with the real decoded ICO preview, not a fake image.
            const image =
              name === "tray-icon-win.ico" && process.platform !== "win32"
                ? nativeImage.createFromBuffer(
                    Buffer.from(options.windowsPreview, "base64"),
                  )
                : nativeImage.createFromPath(path);
            images.set(name, image);
            return image.isEmpty() ? null : image;
          },
          getDesktopTaskSummary: () => ({ running: 0, failed: 0 }),
          showMainWindow: () => {
            showCount++;
          },
          openTaskCenter() {},
          retryLoad() {},
          quitApp() {},
        });
        manager.setupTray();
        manager.setupTray();
        manager.rebuildTrayMenu();
        doubleClick?.();
        // Exercise the real native constructor too, but only for the host OS.
        if (captured && options.platform === process.platform) {
          const nativeTray = new Tray(captured);
          try {
            nativeTray.setImage(captured);
          } finally {
            nativeTray.destroy();
          }
        }
        return {
          host: process.platform,
          loaded,
          createCount,
          screenRequests,
          menuCount,
          showCount,
          originalImage:
            [...images].find(([, image]) => image === captured)?.[0] ?? null,
          empty: captured?.isEmpty(),
          size: captured?.getSize(),
          scales: captured?.getScaleFactors(),
          template: captured?.isTemplateImage(),
          pngs: captured
            ? [1, 2].map((scaleFactor) =>
                captured.toPNG({ scaleFactor }).toString("base64"),
              )
            : [],
        };
      },
      {
        source: compiledManager,
        platform,
        iconsDir,
        missing,
        disabled,
        windowsPreview: assets.get("windows-256").toString("base64"),
      },
    );
  }

  const windows = await runManager("win32");
  assert.deepEqual(windows.loaded, ["tray-icon-win.ico"]);
  assert.equal(
    windows.originalImage,
    "tray-icon-win.ico",
    "preserve the file-backed ICO; a resize/PNG round-trip loses native frame selection",
  );
  assert.equal(
    windows.screenRequests,
    0,
    "the native ICO must not depend on the cursor's display at startup",
  );
  assert.equal(windows.createCount, 1);
  assert.equal(windows.menuCount, 2);
  assert.equal(windows.showCount, 1);

  const mac = await runManager("darwin");
  assert.deepEqual(mac.loaded, ["tray-iconTemplate.png"]);
  assert.equal(mac.originalImage, "tray-iconTemplate.png");
  assert.deepEqual(mac.size, { width: 18, height: 18 });
  assert.deepEqual(
    mac.scales,
    [1, 2],
    "18pt menu icons must retain native 36px Retina pixels",
  );
  assert.equal(mac.screenRequests, 0);
  if (mac.host === "darwin") assert.equal(mac.template, true);
  for (const [index, name] of [
    "tray-iconTemplate.png",
    "tray-iconTemplate@2x.png",
  ].entries()) {
    const png = Buffer.from(mac.pngs[index], "base64");
    assert.equal(png.readUInt32BE(16), 18 * (index + 1));
    const matches = await electronApp.evaluate(
      ({ nativeImage }, images) =>
        nativeImage
          .createFromBuffer(Buffer.from(images.actual, "base64"))
          .toBitmap()
          .equals(
            nativeImage
              .createFromBuffer(Buffer.from(images.expected, "base64"))
              .toBitmap(),
          ),
      {
        actual: mac.pngs[index],
        expected: assets.get(name).toString("base64"),
      },
    );
    assert.equal(matches, true, `tray handoff must preserve ${name} pixels`);
  }

  const windowsFallback = await runManager("win32", {
    missing: ["tray-icon-win.ico"],
  });
  assert.equal(windowsFallback.empty, false);
  assert.deepEqual(windowsFallback.size, { width: 16, height: 16 });
  const macFallback = await runManager("darwin", {
    missing: ["tray-iconTemplate.png"],
  });
  assert.equal(macFallback.empty, false);
  assert.deepEqual(macFallback.size, { width: 18, height: 18 });
  const linux = await runManager("linux");
  assert.equal(linux.loaded[0], "tray-icon.png");
  assert.deepEqual(linux.size, { width: 16, height: 16 });
  const missing = await runManager(process.platform, { missing: ["*"] });
  assert.equal(
    missing.empty,
    false,
    "missing assets must keep a non-empty raster fallback",
  );
  const disabled = await runManager(process.platform, { disabled: true });
  assert.equal(disabled.createCount, 0);
  assert.deepEqual(disabled.loaded, []);
});

console.log(
  "Tray icon assets, native handoff, Retina resolution and fallbacks passed.",
);
