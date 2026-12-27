import { createMMKV } from "react-native-mmkv";
import { Platform } from "react-native";
import type { DownloadedEpisode } from "@noquitlingo/store";

const IOS_PODCAST_DOWNLOAD_PATH =
  /^file:\/\/\/(?:[^?#]*\/)?Containers\/Data\/Application\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/Documents\/(podcasts\/[a-z0-9]+\/([1-9]\d*)\.mp3)$/i;

function rebaseIosPodcastDownloads(raw: string, documents: string) {
  let snapshot: { state?: { downloads?: Record<string, DownloadedEpisode> } };
  try {
    snapshot = JSON.parse(raw);
  } catch {
    return raw;
  }
  let changed = false;
  for (const [key, download] of Object.entries(
    snapshot?.state?.downloads ?? {},
  )) {
    const scope = download?.scopeId;
    const id = download?.episode?.id;
    if (
      typeof scope !== "string" ||
      !scope ||
      key !== `${scope}:${id}` ||
      typeof download.localPath !== "string"
    ) {
      continue;
    }
    const path = IOS_PODCAST_DOWNLOAD_PATH.exec(download.localPath);
    if (!path || path[2] !== String(id)) continue;
    const rebased = documents + path[1];
    if (rebased !== download.localPath) {
      download.localPath = rebased;
      changed = true;
    }
  }
  return changed ? JSON.stringify(snapshot) : raw;
}

export const mobileMMKV = createMMKV({
  id: "noquitlingo-mobile",
});

export const mobileStorage = {
  getItem(key: string): string | null {
    return mobileMMKV.getString(key) ?? null;
  },
  setItem(key: string, value: string): void {
    mobileMMKV.set(key, value);
  },
  removeItem(key: string): void {
    mobileMMKV.remove(key);
  },
};

export const mobileStorageAsync = {
  readReadingProgressKeys(): readonly string[] {
    return mobileMMKV.getAllKeys();
  },
  async getItem(key: string): Promise<string | null> {
    const value = mobileStorage.getItem(key);
    if (value && Platform.OS === "ios" && key === "podcast-downloads") {
      // iOS can move the data container on upgrade. Hydrate scoped Downloads
      // against the current Documents root without changing their identities.
      const { documentDirectory } = await import("expo-file-system/legacy");
      if (documentDirectory)
        return rebaseIosPodcastDownloads(value, documentDirectory);
    }
    return value;
  },
  async setItem(key: string, value: string): Promise<void> {
    mobileStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    mobileStorage.removeItem(key);
  },
};
