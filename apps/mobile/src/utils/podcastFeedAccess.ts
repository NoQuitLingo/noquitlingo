import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  migrateLegacyStorageKey,
  resolveScopedPersistenceKey,
} from "../lib/persistenceScope";

export type PodcastFeedAccessCounts = Record<string, number>;

const LEGACY_STORAGE_KEY = "podcast_access_count";

function normalizePodcastFeedAccessCounts(
  value: unknown,
): PodcastFeedAccessCounts {
  if (!value || typeof value !== "object") {
    return {};
  }

  const counts: PodcastFeedAccessCounts = {};
  for (const [key, rawCount] of Object.entries(value)) {
    if (typeof rawCount !== "number" || !Number.isFinite(rawCount) || rawCount <= 0) {
      continue;
    }
    counts[key] = rawCount;
  }
  return counts;
}

async function resolveStorageKey() {
  const scopedKey = await resolveScopedPersistenceKey(
    "mobile:podcast:access-count",
    "v1",
  );
  await migrateLegacyStorageKey(scopedKey, LEGACY_STORAGE_KEY);
  return scopedKey;
}

async function loadCountsForKey(storageKey: string): Promise<PodcastFeedAccessCounts> {
  try {
    const raw = await AsyncStorage.getItem(storageKey);
    if (!raw) {
      return {};
    }
    return normalizePodcastFeedAccessCounts(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function sortPodcastFeedsByAccessCount<T extends { id: number }>(
  feeds: T[],
  accessCounts: PodcastFeedAccessCounts,
): T[] {
  return feeds
    .map((feed, index) => ({ feed, index }))
    .sort((left, right) => {
      const countDiff =
        (accessCounts[String(right.feed.id)] || 0) -
        (accessCounts[String(left.feed.id)] || 0);
      if (countDiff !== 0) {
        return countDiff;
      }
      return left.index - right.index;
    })
    .map(({ feed }) => feed);
}

export async function getPodcastFeedAccessCounts(): Promise<PodcastFeedAccessCounts> {
  const storageKey = await resolveStorageKey();
  return loadCountsForKey(storageKey);
}

export async function recordPodcastFeedAccess(feedId: number): Promise<void> {
  if (!Number.isFinite(feedId) || feedId <= 0) {
    return;
  }

  const storageKey = await resolveStorageKey();
  const counts = await loadCountsForKey(storageKey);
  const key = String(feedId);
  counts[key] = (counts[key] || 0) + 1;
  await AsyncStorage.setItem(storageKey, JSON.stringify(counts));
}
