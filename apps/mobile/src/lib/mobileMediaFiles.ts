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
  if (!FileSystem.cacheDirectory) throw new Error("Media cache unavailable");
  const directory = kind === "pages" ? "client-page-images" : "client-media";
  const limits =
    kind === "pages" ? PAGE_IMAGE_CACHE_LIMITS : MEDIA_CACHE_LIMITS;
  const root = `${FileSystem.cacheDirectory}${directory}/files/`;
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
    async open(id) {
      const uri = path(id);
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists || info.isDirectory || !("size" in info)) return null;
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
