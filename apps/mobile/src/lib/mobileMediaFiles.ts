import { File, FileMode } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import { randomUUID } from "expo-crypto";
import {
  isMediaFileId,
  isOwnedMediaFileId,
  sniffCachedImage,
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaFiles,
} from "@lumoralingo/shared/client-cache";

/** Only these two private OS-reclaimable raster roots, never caller paths. */
export async function createMobileMediaFiles(
  kind: "covers" | "pages" = "covers",
): Promise<MediaFiles> {
  if (!FileSystem.documentDirectory) throw new Error("Media cache unavailable");
  const directory = kind === "pages" ? "client-page-images" : "client-media";
  const limits =
    kind === "pages" ? PAGE_IMAGE_CACHE_LIMITS : MEDIA_CACHE_LIMITS;
  const root = `${FileSystem.documentDirectory}client-content/${directory}/files/`;
  await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  const path = (id: string, staging = false) => {
    if (!(staging ? isOwnedMediaFileId(id) : isMediaFileId(id)))
      throw new Error("Media cache unavailable");
    return `${root}${id}`;
  };
  return {
    async publish(bytes, mime) {
      if (sniffCachedImage(bytes, limits) !== mime)
        throw new Error("Media cache unavailable");
      const id = `${randomUUID().replace(/-/g, "")}.image`;
      const temporary = path(`${id}.tmp`, true);
      const file = new File(temporary);
      try {
        file.create({ overwrite: false });
        const handle = file.open(FileMode.WriteOnly);
        try {
          // SDK 57 byte writes are synchronous. Yield between bounded chunks so
          // one large image does not monopolize the React Native JS thread.
          for (
            let offset = 0;
            offset < bytes.byteLength;
            offset += 256 * 1024
          ) {
            handle.writeBytes(bytes.subarray(offset, offset + 256 * 1024));
            if (offset + 256 * 1024 < bytes.byteLength)
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
        } finally {
          handle.close();
        }
        await FileSystem.moveAsync({ from: temporary, to: path(id) });
        return id;
      } catch (error) {
        await FileSystem.deleteAsync(temporary, { idempotent: true }).catch(
          () => undefined,
        );
        throw error;
      }
    },
    async matches(id, bytes) {
      const uri = path(id);
      if (bytes.byteLength > limits.maxEntryBytes) return false;
      const info = await FileSystem.getInfoAsync(uri);
      if (
        !info.exists ||
        info.isDirectory ||
        !("size" in info) ||
        info.size !== bytes.byteLength
      )
        return false;
      try {
        const handle = new File(uri).open(FileMode.ReadOnly);
        try {
          if (handle.size !== bytes.byteLength) return false;
          for (
            let offset = 0;
            offset < bytes.byteLength;
            offset += 256 * 1024
          ) {
            const length = Math.min(256 * 1024, bytes.byteLength - offset);
            const stored = handle.readBytes(length);
            if (
              stored.length !== length ||
              !stored.every((byte, index) => byte === bytes[offset + index])
            )
              return false;
            if (offset + length < bytes.byteLength)
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          return handle.size === bytes.byteLength;
        } finally {
          handle.close();
        }
      } catch {
        // The OS may reclaim a cache file between stat and open/read. A failed
        // comparison never authorizes reuse; publication can repair this entity.
        return false;
      }
    },
    async open(id) {
      const uri = path(id);
      let info: { exists: boolean; isDirectory?: boolean; size?: number };
      try {
        // SDK 57 exposes synchronous metadata for this owned local file. No
        // image bytes are read, and a cache hit avoids another bridge turn.
        info = new File(uri).info();
      } catch {
        // File.info rejects directories. Preserve the legacy miss/error
        // boundary for those and for native metadata failures.
        info = await FileSystem.getInfoAsync(uri);
      }
      if (!info.exists || info.isDirectory || typeof info.size !== "number")
        return null;
      return { uri, bytes: info.size, release() {} };
    },
    async remove(id) {
      await FileSystem.deleteAsync(path(id, true), { idempotent: true });
    },
    async list() {
      return (await FileSystem.readDirectoryAsync(root)).filter(
        isOwnedMediaFileId,
      );
    },
  };
}
