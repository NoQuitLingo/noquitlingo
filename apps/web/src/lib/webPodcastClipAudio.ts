import { createStore, get, set, del, keys } from "idb-keyval";
import {
  type PodcastClipAudioStorage,
  PODCAST_CLIP_MAX_BYTES,
} from "@lumoralingo/shared/local-data";
import {
  createDesktopLocalMediaUrl,
  deleteDesktopPath,
  isDesktopRuntime,
  listDesktopDirectoryPage,
  readDesktopBinaryFile,
  saveBlobToDesktopPath,
  statDesktopPath,
} from "../utils/desktopBridge";
import { getDesktopAppDataFilePath } from "../utils/desktopFileSystem";

const files = createStore("lumoralingo-retained-podcast-clips-v1", "audio");
const validKey = (key: string) =>
  /^[a-f0-9]{64}-[1-9][0-9]{0,15}-[a-f0-9]{64}\.m4a$/.test(key);
async function root() {
  const path = await getDesktopAppDataFilePath(
    "podcast-clips",
    "lumoralingo/client-content",
  );
  if (!path) throw new Error("Clip storage unavailable");
  return path;
}
async function pathFor(key: string) {
  if (!validKey(key)) throw new Error("Invalid Clip identity");
  return `${await root()}/${key}`;
}
async function read(key: string): Promise<Uint8Array | null> {
  if (!validKey(key)) throw new Error("Invalid Clip identity");
  if (isDesktopRuntime()) {
    const path = await pathFor(key),
      info = await statDesktopPath(path);
    if (!info) throw new Error("Clip storage unavailable");
    if (
      !info.exists ||
      info.isDirectory ||
      info.size < 12 ||
      info.size > PODCAST_CLIP_MAX_BYTES
    )
      return null;
    const file = await readDesktopBinaryFile(path);
    if (!file) throw new Error("Clip storage unavailable");
    if (file.dataBase64.length > Math.ceil(PODCAST_CLIP_MAX_BYTES / 3) * 4)
      return null;
    const decoded = atob(file.dataBase64);
    return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
  }
  const blob = await get<Blob>(key, files);
  if (
    !(blob instanceof Blob) ||
    blob.size < 12 ||
    blob.size > PODCAST_CLIP_MAX_BYTES
  )
    return null;
  return new Uint8Array(await blob.arrayBuffer());
}
export function createWebPodcastClipAudioStorage(): PodcastClipAudioStorage {
  return {
    async sha256(bytes) {
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(bytes).buffer,
      );
      return Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    },
    files: {
      read,
      async write(key, bytes) {
        if (
          !validKey(key) ||
          bytes.length < 12 ||
          bytes.length > PODCAST_CLIP_MAX_BYTES
        )
          throw new Error("Invalid Clip bytes");
        const blob = new Blob([new Uint8Array(bytes)], { type: "audio/mp4" });
        if (isDesktopRuntime()) {
          // The generic save bridge chooses a new filename on collisions.
          // Repair only this hash-owned path before publishing its replacement.
          const path = await pathFor(key);
          const info = await statDesktopPath(path);
          if (!info || (info.exists && !(await deleteDesktopPath(path))))
            throw new Error("Clip storage unavailable");
          const result = await saveBlobToDesktopPath(await root(), key, blob);
          if (
            !result.ok ||
            result.savedPath?.replace(/\\/g, "/") !== path.replace(/\\/g, "/")
          )
            throw new Error("Clip storage unavailable");
        } else await set(key, blob, files);
      },
      async open(key) {
        if (isDesktopRuntime()) {
          const uri = await createDesktopLocalMediaUrl(await pathFor(key));
          return uri ? { uri, release() {} } : null;
        }
        const bytes = await read(key);
        if (!bytes) return null;
        const uri = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: "audio/mp4" }),
        );
        return {
          uri,
          release() {
            URL.revokeObjectURL(uri);
          },
        };
      },
      async remove(key) {
        if (!validKey(key)) throw new Error("Invalid Clip identity");
        if (isDesktopRuntime()) {
          const path = await pathFor(key);
          const info = await statDesktopPath(path);
          if (!info || (info.exists && !(await deleteDesktopPath(path))))
            throw new Error("Clip storage unavailable");
        } else await del(key, files);
      },
      async list(prefix) {
        if (!/^[a-f0-9]{64}-$/.test(prefix))
          throw new Error("Invalid Clip scope");
        if (!isDesktopRuntime()) {
          const names = await keys(files);
          return names.filter(
            (key): key is string =>
              typeof key === "string" &&
              key.startsWith(prefix) &&
              validKey(key),
          );
        }
        const directoryPath = await root(),
          names: string[] = [];
        let after: string | undefined;
        // Resolve only a complete listing: the shared owner starts orphan removal
        // after this promise resolves, so a failed later page must reject it all.
        while (true) {
          const page = await listDesktopDirectoryPage(directoryPath, after);
          if (page.status === "unavailable")
            throw new Error("Clip storage unavailable");
          let previous = after;
          for (const file of page.entries) {
            if (
              (previous !== undefined && file.name <= previous) ||
              file.path.replace(/\\/g, "/") !==
                `${directoryPath.replace(/\\/g, "/")}/${file.name}`
            )
              throw new Error("Clip storage unavailable");
            previous = file.name;
            if (
              !file.isDirectory &&
              file.name.startsWith(prefix) &&
              validKey(file.name)
            )
              names.push(file.name);
          }
          if (page.status === "complete") return names;
          if (
            !page.nextCursor ||
            (after !== undefined && page.nextCursor <= after) ||
            (previous !== undefined && page.nextCursor < previous)
          )
            throw new Error("Clip storage unavailable");
          after = page.nextCursor;
        }
      },
    },
  };
}
