import { createHash } from "node:crypto";
import { createReadStream, lstatSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import electronUpdater, { type UpdateInfo } from "electron-updater";
import {
  parseUpdateInfo,
  type ProviderRuntimeOptions,
} from "electron-updater/out/providers/Provider.js";
import type { UpdateOffer } from "@noquitlingo/shared/updates";

type Artifact = UpdateOffer["installer"];
type Location = "url" | "fallback_url";

const VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-beta\.[1-9]\d*)?$/;

export function isUpdateVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 80 && VERSION.test(value);
}

function approvedFeed(offer: UpdateOffer): Artifact {
  const { version, channel, installer, assets } = offer;
  const feed = assets.find((file) => file.name === "latest.yml");
  if (
    !isUpdateVersion(version) ||
    offer.build !== null ||
    channel !== (version.includes("-beta.") ? "preview" : "stable") ||
    installer.name !== `noquitlingo-desktop-${version}-win-x64.exe` ||
    assets.length !== 2 ||
    !assets.some((file) => file.name === `${installer.name}.blockmap`) ||
    !feed ||
    feed.size > 256 * 1024
  )
    throw new Error("Invalid Windows update target");

  const primary = `https://downloads.noquitlingo.com/windows/x64/${channel}/${version}/`;
  const mirror = `https://github.com/NoQuitLingo/noquitlingo/releases/download/desktop-v${version}/`;
  for (const file of [installer, ...assets]) {
    if (
      file.url !== primary + file.name ||
      file.fallback_url !== mirror + file.name ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0 ||
      file.size > 2_147_483_647 ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
    )
      throw new Error("Invalid Windows update artifact");
  }
  return feed;
}

class TemporaryTransferError extends Error {}

// Only the network boundary can authorize failover. Local I/O, TLS, policy,
// metadata, signature and integrity failures must never trigger a second source.
async function transport<T>(
  request: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  try {
    return await request;
  } catch (error) {
    const cause =
      error instanceof Error
        ? (error.cause as NodeJS.ErrnoException | undefined)
        : undefined;
    if (
      signal.reason?.name === "TimeoutError" ||
      /^(?:EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET))$/.test(
        cause?.code ?? "",
      )
    )
      throw new TemporaryTransferError();
    throw error;
  }
}

async function* download(
  file: Artifact,
  location: Location,
  parent: AbortSignal,
) {
  const signal = AbortSignal.any([
    parent,
    AbortSignal.timeout(file.name === "latest.yml" ? 30_000 : 30 * 60_000),
  ]);
  const get = (url: string) =>
    transport(
      fetch(url, {
        signal,
        redirect: "manual",
        credentials: "omit",
        headers: { "Accept-Encoding": "identity" },
      }),
      signal,
    );
  let response = await get(file[location]);
  if (location === "fallback_url" && response.status === 302) {
    await response.body?.cancel();
    const target = new URL(response.headers.get("location") ?? "");
    if (
      target.origin !== "https://release-assets.githubusercontent.com" ||
      target.username ||
      target.password ||
      target.hash ||
      !/^\/github-production-release-asset\/\d+\/[a-f0-9-]+$/i.test(
        target.pathname,
      )
    )
      throw new Error("Unexpected GitHub release redirect");
    response = await get(target.href);
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    if ([408, 429, 500, 502, 503, 504].includes(response.status))
      throw new TemporaryTransferError();
    throw new Error("Update transfer denied");
  }
  const length = response.headers.get("content-length");
  const reader = response.body.getReader();
  try {
    if (length !== null && length !== String(file.size))
      throw new Error("Unexpected update length");
    while (true) {
      const chunk = await transport(reader.read(), signal);
      if (chunk.done) break;
      yield chunk.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function* verified(file: Artifact, source: AsyncIterable<Uint8Array>) {
  const sha256 = createHash("sha256");
  const sha512 = createHash("sha512");
  let size = 0;
  for await (const chunk of source) {
    size += chunk.byteLength;
    if (size > file.size) throw new Error("Oversized update file");
    sha256.update(chunk);
    sha512.update(chunk);
    yield chunk;
  }
  if (
    size !== file.size ||
    sha256.digest("hex") !== file.sha256 ||
    sha512.digest("base64") !== file.sha512
  )
    throw new Error("Invalid update file");
}

async function readFeed(
  feed: Artifact,
  installer: Artifact,
  version: string,
  location: Location,
  signal: AbortSignal,
) {
  const bytes: Uint8Array[] = [];
  for await (const chunk of verified(feed, download(feed, location, signal)))
    bytes.push(chunk);
  const info = parseUpdateInfo(
    Buffer.concat(bytes).toString("utf8"),
    feed.name,
    new URL(feed[location]),
  );
  const file = info.files?.[0];
  if (
    info.version !== version ||
    info.path !== installer.name ||
    info.sha512 !== installer.sha512 ||
    !Array.isArray(info.files) ||
    info.files.length !== 1 ||
    file?.url !== installer.name ||
    file.sha512 !== installer.sha512 ||
    file.size !== installer.size ||
    "packages" in info ||
    file.isAdminRightsRequired
  )
    throw new Error("Feed does not match approved installer");
  return info;
}

class WindowsInstaller extends electronUpdater.NsisUpdater {
  async verifyFiles(paths: string[], file: Artifact, signal: AbortSignal) {
    const [path] = paths;
    if (
      paths.length !== 1 ||
      !this.downloadedUpdateHelper ||
      path !== this.installerPath ||
      path !==
        join(this.downloadedUpdateHelper.cacheDirForPendingUpdate, file.name)
    )
      throw new Error("Unexpected installer path");
    // electron-updater can satisfy downloadUpdate from a previous launch's cache.
    const before = lstatSync(path, { bigint: true });
    if (!before.isFile() || before.size !== BigInt(file.size))
      throw new Error("Invalid installer");
    for await (const _ of verified(file, createReadStream(path, { signal }))) {
      // Rehash the actual executable without accumulating it in memory.
    }
    return () => {
      signal.throwIfAborted();
      const after = lstatSync(path, { bigint: true });
      if (
        !after.isFile() ||
        after.ino !== before.ino ||
        after.ctimeNs !== before.ctimeNs ||
        after.mtimeNs !== before.mtimeNs ||
        after.size !== before.size
      )
        throw new Error("Installer changed during shutdown");
      this.quitAndInstall(true, true);
      // BaseUpdater reports a synchronous handoff failure by clearing this
      // flag rather than throwing. Don't leave the shell frozen in that case.
      if (!this.quitAndInstallCalled) throw new Error("Installer not started");
    };
  }
}

// Fail over each artifact independently. A feed outage must not send a
// working installer download to GitHub (or vice versa).
async function withMirror<T>(
  signal: AbortSignal,
  transfer: (location: Location) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  try {
    return await transfer("url");
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof TemporaryTransferError)) throw error;
    return transfer("fallback_url");
  }
}

// The shared verifier pins the exact target, both origins and both digests.
// Only a transient network failure can restart a transfer from its mirror.
export async function downloadApprovedInstaller(
  installer: Artifact,
  destination: string,
  signal: AbortSignal,
) {
  await withMirror(signal, async (location) => {
    if (location === "fallback_url") await unlink(destination);
    await writeFile(
      destination,
      verified(installer, download(installer, location, signal)),
      {
        flag: "wx",
        mode: 0o600,
        signal,
      },
    );
  });
}

export async function verifyInstallerBytes(
  installer: Artifact,
  stream: AsyncIterable<Uint8Array>,
) {
  for await (const _ of verified(installer, stream)) {
    // Verify the staged file without buffering it in memory.
  }
}

export function readWindowsReleaseFeed(
  offer: UpdateOffer,
  signal: AbortSignal,
) {
  const feed = approvedFeed(offer);
  return withMirror(signal, (location) =>
    readFeed(feed, offer.installer, offer.version, location, signal),
  );
}

export async function prepareWindowsUpdate(
  offer: UpdateOffer,
  signal: AbortSignal,
  verifying: () => void,
) {
  const { installer, version } = offer;
  const updater = new WindowsInstaller();
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  // Differential mode can silently retry another blockmap/installer URL and
  // cannot bind the old blockmap to this offer. V1 always verifies a full EXE.
  updater.disableDifferentialDownload = true;
  updater.allowPrerelease = offer.channel === "preview";
  updater.channel = "latest";
  updater.allowDowngrade = false;
  updater.setFeedURL({
    provider: "custom",
    updateProvider: class extends electronUpdater.Provider<UpdateInfo> {
      constructor(
        _config: unknown,
        _updater: unknown,
        runtime: ProviderRuntimeOptions,
      ) {
        super(runtime);
        // This executor is private to the new NsisUpdater. Keep its normal
        // cache, signature and install lifecycle, but not arbitrary redirects,
        // staging IDs or implicit retries on an untrusted download host.
        this.executor.download = async (url, destination) => {
          if (url.href !== installer.url)
            throw new Error("Unexpected installer URL");
          await downloadApprovedInstaller(installer, destination, signal);
          return destination;
        };
      }
      getLatestVersion() {
        return readWindowsReleaseFeed(offer, signal);
      }
      resolveFiles(info: UpdateInfo) {
        return [{ url: new URL(installer.url), info: info.files[0] }];
      }
    },
  });
  const result = await updater.checkForUpdates();
  signal.throwIfAborted();
  if (!result?.isUpdateAvailable || result.updateInfo.version !== version)
    throw new Error("Windows update not available");
  const cancel = () => result.cancellationToken?.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const paths = await updater.downloadUpdate(result.cancellationToken);
    signal.throwIfAborted();
    verifying();
    return await updater.verifyFiles(paths, installer, signal);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
