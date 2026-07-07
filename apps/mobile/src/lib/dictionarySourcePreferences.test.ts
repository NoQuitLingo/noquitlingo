import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());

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

import {
  setDictionarySourcePreferenceIds,
  setSyncedDictionaryPreferenceWriter,
} from "./dictionarySourcePreferences";

describe("dictionary source preferences", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storage.clear();
    setSyncedDictionaryPreferenceWriter(null);
  });

  it("persists local fallback and writes normalized source ids through synced preferences", async () => {
    const writer = vi.fn(async () => undefined);
    setSyncedDictionaryPreferenceWriter(writer);

    await setDictionarySourcePreferenceIds([
      "local_collins",
      "free_ecdict",
      "local_collins",
    ]);

    expect(storage.get("lumoralingo-mobile-dictionary-source-preferences")).toBe(
      JSON.stringify({
        enabledDictionarySourceIds: ["local_collins", "free_ecdict"],
      }),
    );
    expect(writer).toHaveBeenCalledWith(["local_collins", "free_ecdict"]);
  });
});
