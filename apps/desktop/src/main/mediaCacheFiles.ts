import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  isMediaFileId,
  isOwnedMediaFileId,
  sniffCachedImage,
  type MediaFiles,
} from "@noquitlingo/shared/client-cache";

/** The caller supplies an application-owned root and an opaque protocol resolver,
 * not a renderer-provided path or an arbitrary file:// URL resolver. */
export async function createDesktopMediaFiles(
  root: string,
  uriForId: (id: string) => string,
): Promise<MediaFiles> {
  if (!isAbsolute(root)) throw new Error("Media cache unavailable");
  const directory = resolve(root);
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory())
    throw new Error("Media cache unavailable");
  const path = (id: string, staging = false) => {
    if (!(staging ? isOwnedMediaFileId(id) : isMediaFileId(id)))
      throw new Error("Media cache unavailable");
    return join(directory, id);
  };
  return {
    async publish(bytes, mime) {
      if (sniffCachedImage(bytes) !== mime)
        throw new Error("Media cache unavailable");
      const id = `${randomUUID().replace(/-/g, "")}.image`;
      const temporary = path(`${id}.tmp`, true);
      try {
        await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
        await rename(temporary, path(id));
        return id;
      } catch (error) {
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    },
    async matches(id, bytes) {
      const file = path(id);
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.size !== bytes.byteLength) return false;
        return (await readFile(file)).equals(bytes);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    },
    async open(id) {
      const file = path(id);
      let info;
      try {
        info = await lstat(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      if (!info.isFile()) return null;
      return { uri: uriForId(id), bytes: info.size, release() {} };
    },
    async remove(id) {
      // unlink cannot recursively remove directories or follow symlink targets.
      try {
        await unlink(path(id, true));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    },
    async list() {
      return (await readdir(directory)).filter(isOwnedMediaFileId);
    },
  };
}
