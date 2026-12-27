import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

export const iconsDir = resolve(import.meta.dirname, "../assets/icons");
export const windowsIconSizes = [
  16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 256,
];

export async function withTrayIconFixture(run) {
  const profile = await mkdtemp(join(tmpdir(), "noquitlingo-tray-icons-"));
  let electronApp;
  try {
    const env = { ...process.env, NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        `--user-data-dir=${profile}`,
        resolve(import.meta.dirname, "tray-icon-fixture.cjs"),
      ],
      env,
    });
    const page = await electronApp.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    return await run({ electronApp, page });
  } finally {
    try {
      await electronApp?.close();
    } finally {
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

// Each frame is rasterized from the SVG at its final pixel size, never resized
// from another PNG. The pinned Electron/Skia renderer is shared with the tests.
export async function renderTrayImages(page) {
  const windowsSvg = await readFile(
    join(iconsDir, "tray-icon-win.svg"),
    "utf8",
  );
  const templateSvg = await readFile(join(iconsDir, "tray-icon.svg"), "utf8");
  const requests = [
    ...windowsIconSizes.map((size) => ({
      name: `windows-${size}`,
      svg: windowsSvg,
      size,
      template: false,
    })),
    ...[1, 2].map((scale) => ({
      name: scale === 1 ? "tray-iconTemplate.png" : "tray-iconTemplate@2x.png",
      svg: templateSvg,
      size: 18 * scale,
      template: true,
    })),
  ];
  const images = await page.evaluate(async (requests) => {
    const results = [];
    for (const { name, svg, size, template } of requests) {
      const image = new Image();
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0, size, size);
      if (template) {
        context.globalCompositeOperation = "source-in";
        context.fillStyle = "#000000";
        context.fillRect(0, 0, size, size);
      }
      results.push([name, canvas.toDataURL("image/png").split(",")[1]]);
    }
    return results;
  }, requests);
  return new Map(
    images.map(([name, base64]) => [name, Buffer.from(base64, "base64")]),
  );
}

export function encodeWindowsIco(images) {
  const directory = Buffer.alloc(6 + windowsIconSizes.length * 16);
  directory.writeUInt16LE(1, 2); // ICO, not CUR.
  directory.writeUInt16LE(windowsIconSizes.length, 4);
  const frames = [];
  let offset = directory.length;
  windowsIconSizes.forEach((size, index) => {
    const png = images.get(`windows-${size}`);
    const entry = 6 + index * 16;
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4); // Color planes.
    directory.writeUInt16LE(32, entry + 6); // RGBA.
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    frames.push(png);
    offset += png.length;
  });
  return Buffer.concat([directory, ...frames]);
}

async function generate() {
  await withTrayIconFixture(async ({ page }) => {
    const images = await renderTrayImages(page);
    const files = new Map([
      ["tray-icon-win.ico", encodeWindowsIco(images)],
      ["tray-icon-win.png", images.get("windows-64")],
      ["tray-iconTemplate.png", images.get("tray-iconTemplate.png")],
      ["tray-iconTemplate@2x.png", images.get("tray-iconTemplate@2x.png")],
    ]);
    for (const [name, buffer] of files) {
      await writeFile(join(iconsDir, name), buffer);
      console.log(`Generated ${join(iconsDir, name)}`);
    }
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await generate();
}
