import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());
const randomUUIDMock = vi.hoisted(() => vi.fn());

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn((key: string) => Promise.resolve(storage.get(key) ?? null)),
    setItem: vi.fn((key: string, value: string) => {
      storage.set(key, value);
      return Promise.resolve();
    }),
    removeItem: vi.fn((key: string) => {
      storage.delete(key);
      return Promise.resolve();
    }),
  },
}));

vi.mock("expo-crypto", () => ({
  randomUUID: randomUUIDMock,
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  getActiveNativePodcastSyncScopeIdSync,
  getOrCreateNativePodcastSyncScopeToken,
  invalidateMobilePersistenceScopeCache,
} from "./persistenceScope";

describe("native podcast sync scope token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storage.clear();
    randomUUIDMock.mockReset();
    invalidateMobilePersistenceScopeCache();
  });

  it("creates one canonical opaque token per raw scope with per-scope single-flight", async () => {
    randomUUIDMock.mockReturnValue("uuid-scope-token");

    const [first, second] = await Promise.all([
      getOrCreateNativePodcastSyncScopeToken("account=a|backend=https%3A%2F%2Fapi.example"),
      getOrCreateNativePodcastSyncScopeToken("account=a|backend=https%3A%2F%2Fapi.example"),
    ]);

    expect(first).toBe("uuid-scope-token");
    expect(second).toBe("uuid-scope-token");
    expect(randomUUIDMock).toHaveBeenCalledTimes(1);
    expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  });

  it("fails closed when secure random UUID generation is unavailable", async () => {
    randomUUIDMock.mockReturnValue("");

    await expect(
      getOrCreateNativePodcastSyncScopeToken("account=a|backend=default"),
    ).rejects.toThrow(/secure native podcast sync scope token/i);
    expect(getActiveNativePodcastSyncScopeIdSync()).toBeNull();
  });
});
