import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { normalizeFsPath } from "../pathSecurity";
import { isPodcastAudioPath } from "./native/platform.mjs";

// Read only the completed, owner-bound download index from desktopAudioLibrary.
// Neither a filename found by scanning Downloads nor a renderer path is a grant.
type AudioRow = {
  path: string;
  updatedAt: string;
  size: number;
  mtimeMs: number;
};
type Index = Record<string, AudioRow>;
export async function readAudioIndex(
  appData: string,
  scope: string,
): Promise<Index> {
  const digest = createHash("sha256").update(scope).digest("hex");
  const path = join(
    appData,
    "noquitlingo",
    `desktop_exported_audio_map_v2_${digest}.json`,
  );
  const info = await lstat(path);
  if (!info.isFile() || info.size > 16 * 1024 * 1024)
    throw new Error("Invalid audio index");
  const index = JSON.parse(await readFile(path, "utf8"));
  if (
    index?.scope !== scope ||
    index.version !== 2 ||
    !index.records ||
    typeof index.records !== "object"
  )
    throw new Error("Invalid audio owner");
  return index.records;
}

export async function resolveAudio(
  index: Index,
  episode: number,
  allowed: (path: string) => boolean,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const row = index[episode];
  if (
    !row ||
    typeof row.updatedAt !== "string" ||
    !row.updatedAt ||
    typeof row.path !== "string" ||
    !isPodcastAudioPath(row.path) ||
    !allowed(row.path) ||
    normalizeFsPath(await realpath(row.path)) !== normalizeFsPath(row.path)
  ) {
    throw new Error("Episode not downloaded");
  }
  const before = await lstat(row.path);
  if (
    !before.isFile() ||
    !before.size ||
    before.size !== row.size ||
    Math.floor(before.mtimeMs) !== row.mtimeMs
  )
    throw new Error("Download changed");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(row.path, {
    signal,
    highWaterMark: 1024 * 1024,
  }))
    hash.update(chunk);
  const after = await lstat(row.path);
  if (
    !after.isFile() ||
    before.ino !== after.ino ||
    before.dev !== after.dev ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ctimeMs !== after.ctimeMs
  )
    throw new Error("Download changed");
  return { path: row.path, updatedAt: row.updatedAt, sha: hash.digest("hex") };
}
