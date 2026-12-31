import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { ModelFile } from "../modelFiles";
import { isLocalPath } from "./native/platform.mjs";

function hubDirectory() {
  const env = process.env;
  const home = homedir();
  const cache = env.XDG_CACHE_HOME || join(home, ".cache");
  const hub =
    env.HF_HUB_CACHE ||
    env.HUGGINGFACE_HUB_CACHE ||
    join(env.HF_HOME || join(cache, "huggingface"), "hub");
  return hub.replace(/^~(?=[\\/]|$)/, () => home);
}

// The cache is optional, read-only and can be pruned during an install.
const inspect = (path: string) => lstat(path).catch(() => undefined);

async function* candidates(model: ModelFile, signal: AbortSignal) {
  const hub = hubDirectory();
  if (!isLocalPath(hub)) return;
  const repo = join(hub, `models--${model.repository.replaceAll("/", "--")}`);
  if (!(await inspect(repo))?.isDirectory()) return;

  // Large Hub blobs are addressed by the same SHA-256 as our catalog.
  const blobs = join(repo, "blobs");
  const hasBlobs = (await inspect(blobs))?.isDirectory();
  if (hasBlobs) yield join(blobs, model.sha256);

  // Windows may store regular copies. A different commit can still contain
  // exactly the pinned bytes; the caller verifies the staged copy in all cases.
  const snapshots = join(repo, "snapshots");
  if (!(await inspect(snapshots))?.isDirectory()) return;
  const revisions = await readdir(snapshots).catch(() => []);
  for (const revision of new Set([model.revision, ...revisions])) {
    signal.throwIfAborted();
    if (!/^[a-f0-9]{40}$/.test(revision)) continue;
    const directory = join(snapshots, revision);
    if (!(await inspect(directory))?.isDirectory()) continue;
    const path = join(directory, model.remote);
    const entry = await inspect(path);
    if (entry?.isFile()) yield path;
    else if (entry?.isSymbolicLink() && hasBlobs) {
      // Small files can link to Git blobs. Never follow arbitrary symlinks.
      const link = await readlink(path).catch(() => undefined);
      if (!link) continue;
      const target = resolve(directory, link);
      if (dirname(target) === blobs && /^[a-f0-9]{40}$/.test(basename(target)))
        yield target;
    }
  }
}

async function* readCached(path: string, bytes: number, signal: AbortSignal) {
  try {
    yield* createReadStream(path, {
      signal,
      highWaterMark: 1024 * 1024,
      end: bytes - 1,
    });
  } catch {
    // A short read fails staging verification. Cancellation must never trigger
    // a network fallback, and destination write errors propagate to the caller.
    signal.throwIfAborted();
  }
}

export async function* cachedModelFiles(model: ModelFile, signal: AbortSignal) {
  for await (const path of candidates(model, signal)) {
    signal.throwIfAborted();
    const entry = await inspect(path);
    if (entry?.isFile() && entry.size === model.bytes)
      yield readCached(path, model.bytes, signal);
  }
}
