import { join } from "node:path";
import {
  createSqliteMediaIndex,
  createFileMediaStorage,
} from "@lumoralingo/shared/client-cache";
import { createDesktopCacheDatabase } from "./cacheDatabase";
import { createDesktopMediaFiles } from "./mediaCacheFiles";

export async function createDesktopMediaCacheStore(
  root: string,
  uriForId: (id: string) => string,
) {
  const index = await createDesktopCacheDatabase(
    join(root, "media-index.sqlite"),
    createSqliteMediaIndex,
  );
  try {
    const files = await createDesktopMediaFiles(join(root, "files"), uriForId);
    const storage = createFileMediaStorage(index, files);
    await storage.repair(Date.now());
    return {
      ...storage,
      async close() {
        try {
          await storage.usage();
        } catch {
          // Drain the file queue even if an index query fails. Cache health is
          // irrelevant to close; an actual database.close failure still throws.
        } finally {
          await index.close();
        }
      },
    };
  } catch (error) {
    await index.close();
    throw error;
  }
}
