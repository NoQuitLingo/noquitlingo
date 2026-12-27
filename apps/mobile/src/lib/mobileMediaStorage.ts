import { Platform } from "react-native";
import {
  createFileMediaStorage,
  createSqliteMediaIndex,
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
} from "@noquitlingo/shared/client-cache";
import { createMobileCacheDatabase } from "./mobileCacheDatabase";
import { createMobileMediaFiles } from "./mobileMediaFiles";
import { removeLegacyCoverCache } from "./legacyCoverCache";
import { removeLegacyPageImageCache } from "./legacyPageImageCache";

export async function createMobileMediaStorage(
  kind: "covers" | "pages" = "covers",
) {
  const limits =
    kind === "pages" ? PAGE_IMAGE_CACHE_LIMITS : MEDIA_CACHE_LIMITS;
  return createMobileCacheDatabase(
    kind === "pages" ? "client-page-images" : "client-media",
    "media-index.sqlite",
    async (driver) => {
      const index = await createSqliteMediaIndex(driver, limits);
      if (kind === "covers") await removeLegacyCoverCache();
      else await removeLegacyPageImageCache();
      const files = await createMobileMediaFiles(kind);
      const storage = createFileMediaStorage(index, files, {
        limits,
        openOnCommit: kind === "covers" && Platform.OS === "android",
      });
      await storage.repair(Date.now());
      return storage;
    },
  );
}
