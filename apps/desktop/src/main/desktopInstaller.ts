import { app, autoUpdater } from "electron";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import type { UpdateOffer, UpdateTarget } from "@noquitlingo/shared/updates";
import {
  downloadApprovedInstaller,
  isUpdateVersion,
  prepareWindowsUpdate,
  verifyInstallerBytes,
} from "./windowsReleaseCheck";

const execute = promisify(execFile);

export function desktopUpdateTarget(): Exclude<
  UpdateTarget,
  { platform: "android" }
> | null {
  if (process.platform === "win32" && process.arch === "x64")
    return { platform: "windows", arch: "x64", distribution: "nsis" };
  if (process.platform === "darwin" && process.arch === "arm64")
    return { platform: "macos", arch: "arm64", distribution: "zip" };
  if (process.platform === "linux" && process.arch === "x64")
    return { platform: "linux", arch: "x64", distribution: "deb" };
  return null;
}

const linuxExecutable = "/opt/NoQuitLingo/noquitlingo";

// electron-builder maps the SemVer prerelease separator to Debian's tilde.
function debVersion(version: string) {
  return version.replace("-beta.", "~beta.");
}

async function requireInstalledDeb(version: string) {
  const { stdout } = await execute("/usr/bin/dpkg-query", [
    "--show",
    "--showformat=${Status} ${Package} ${Architecture} ${Version}",
    "noquitlingo:amd64",
  ]);
  if (
    stdout.trim() !==
    `install ok installed noquitlingo amd64 ${debVersion(version)}`
  )
    throw new Error("Unexpected installed Debian package");
}

// Keep the verified descriptor open through authorization. Neither the renderer
// nor a replaced download pathname can redirect dpkg to a different archive.
async function verifyDeb(file: FileHandle, version: string) {
  const { stdout } = await execute("/usr/bin/dpkg-deb", [
    "--show",
    "--showformat=${Package} ${Architecture} ${Version}",
    `/proc/${process.pid}/fd/${file.fd}`,
  ]);
  if (stdout.trim() !== `noquitlingo amd64 ${debVersion(version)}`)
    throw new Error("Unexpected Debian package");
}

async function installDeb(file: FileHandle, version: string) {
  // No shell or elevation fallback. Once authorized, never kill dpkg on a
  // renderer disconnect, timeout or full stdout buffer.
  await new Promise<void>((resolve, reject) => {
    const installer = spawn(
      "/usr/bin/pkexec",
      [
        "--disable-internal-agent",
        "/usr/bin/dpkg",
        "--refuse-downgrade",
        "--install",
        `/proc/${process.pid}/fd/${file.fd}`,
      ],
      { stdio: "ignore" },
    );
    installer.once("error", reject);
    installer.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("Debian installation did not complete"));
    });
  });
  await requireInstalledDeb(version);
  return () => {
    app.relaunch({ execPath: linuxExecutable });
    app.quit();
  };
}

// Squirrel has no cancel API. A timed-out attempt must settle before another
// feed can be issued, and a late native error must still have a listener.
let macPending = false;

// Squirrel.Mac requires an HTTP feed and enforces the running application's
// signing identity. Serve only this verified ZIP, never a remote feed or path.
async function stageMac(file: FileHandle, size: number, signal: AbortSignal) {
  if (macPending) throw new Error("Native update already pending");
  const feed = `/${randomUUID()}`;
  const archive = `/${randomUUID()}.zip`;
  const server = createServer();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(5 * 60_000)]);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No local update feed");
    const host = `127.0.0.1:${address.port}`;
    const origin = `http://${host}`;
    server.on("request", (request, response) => {
      if (request.method !== "GET" || request.headers.host !== host) {
        response.writeHead(404).end();
      } else if (request.url === feed) {
        response.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        response.end(JSON.stringify({ url: origin + archive }));
      } else if (request.url === archive) {
        response.writeHead(200, {
          "Content-Type": "application/zip",
          "Content-Length": size,
        });
        const stream = file.createReadStream({
          start: 0,
          end: size - 1,
          autoClose: false,
        });
        response.once("close", () => {
          if (!response.writableFinished) stream.destroy();
        });
        stream.once("error", () => response.destroy());
        stream.pipe(response);
      } else response.writeHead(404).end();
    });
    timeout.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      function cleanup() {
        timeout.removeEventListener("abort", abort);
        autoUpdater.off("error", failed);
        autoUpdater.off("update-not-available", failed);
        autoUpdater.off("update-downloaded", ready);
      }
      function abort() {
        // Closing the feed ends the transfer. Leave the native listeners in
        // place to consume its eventual terminal event, not a future attempt's.
        reject(new Error("macOS update interrupted"));
      }
      function failed() {
        cleanup();
        macPending = false;
        reject(new Error("macOS did not approve the update"));
      }
      function ready() {
        cleanup();
        // Squirrel has accepted the release and will apply it on quit.
        autoUpdater.once("error", () => {
          macPending = false;
        });
        resolve();
      }
      macPending = true;
      timeout.addEventListener("abort", abort, { once: true });
      autoUpdater.once("error", failed);
      autoUpdater.once("update-not-available", failed);
      autoUpdater.once("update-downloaded", ready);
      try {
        autoUpdater.setFeedURL({ url: origin + feed });
        autoUpdater.checkForUpdates();
      } catch {
        failed();
      }
    });
    return () =>
      new Promise<void>((resolve, reject) => {
        function cleanup() {
          autoUpdater.off("error", failed);
          app.off("will-quit", quitting);
        }
        function failed() {
          cleanup();
          reject(new Error("macOS could not restart the app"));
        }
        function quitting() {
          cleanup();
          resolve();
        }
        autoUpdater.once("error", failed);
        app.once("will-quit", quitting);
        try {
          autoUpdater.quitAndInstall();
        } catch {
          failed();
        }
      });
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export type DesktopHandoff = () => Promise<() => void | Promise<void>>;

export async function withDesktopInstaller(
  offer: UpdateOffer,
  signal: AbortSignal,
  verifying: () => void,
  handoff: (prepare: DesktopHandoff) => Promise<void>,
) {
  const target = desktopUpdateTarget();
  if (!target) throw new Error("Unsupported update target");
  if (target.platform === "windows") {
    const install = await prepareWindowsUpdate(offer, signal, verifying);
    return handoff(async () => install);
  }
  const { installer, version, channel } = offer;
  const linux = target.platform === "linux";
  const suffix = linux ? "linux-amd64.deb" : "mac-arm64.zip";
  const name = `noquitlingo-desktop-${version}-${suffix}`;
  if (
    !isUpdateVersion(version) ||
    offer.build !== null ||
    offer.assets.length !== 0 ||
    channel !== (version.includes("-beta.") ? "preview" : "stable") ||
    installer.name !== name ||
    installer.url !==
      `https://downloads.noquitlingo.com/${target.platform}/${target.arch}/${channel}/${version}/${name}` ||
    installer.fallback_url !==
      `https://github.com/NoQuitLingo/noquitlingo/releases/download/desktop-v${version}/${name}`
  )
    throw new Error("Unexpected desktop update target");
  if (linux) {
    if (app.getPath("exe") !== linuxExecutable)
      throw new Error("Not an installed Debian package");
    await access("/usr/bin/pkexec", constants.X_OK);
    await requireInstalledDeb(app.getVersion());
  } else if (macPending) {
    throw new Error("Native update already pending");
  }

  const directory = await mkdtemp(
    join(app.getPath("temp"), "noquitlingo-update-"),
  );
  let file: FileHandle | undefined;
  try {
    try {
      const path = join(directory, name);
      await downloadApprovedInstaller(installer, path, signal);
      signal.throwIfAborted();
      verifying();
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } finally {
      // Unlink before verification. Only the descriptor survives a successful
      // transfer, and restart does not have to wait for temporary file cleanup.
      await rm(directory, { recursive: true, force: true });
    }
    const pinned = file;
    const before = await pinned.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 0n ||
      before.size !== BigInt(installer.size)
    )
      throw new Error("Unexpected staged installer");
    await verifyInstallerBytes(
      installer,
      pinned.createReadStream({ autoClose: false, signal }),
    );
    if (linux) await verifyDeb(pinned, version);
    signal.throwIfAborted();
    await handoff(async () => {
      const after = await pinned.stat({ bigint: true });
      if (
        before.ctimeNs !== after.ctimeNs ||
        before.mtimeNs !== after.mtimeNs ||
        before.size !== after.size
      )
        throw new Error("Installer changed during shutdown");
      signal.throwIfAborted();
      return linux
        ? installDeb(pinned, version)
        : stageMac(pinned, installer.size, signal);
    });
  } finally {
    await file?.close();
  }
}
