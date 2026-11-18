import { beforeEach, expect, it, vi } from "vitest";

const { rows, native } = vi.hoisted(() => {
  const rows = new Map<string, string>();
  return {
    rows,
    native: {
      getString: (key: string) => rows.get(key),
      set: (key: string, value: string) => {
        rows.set(key, value);
      },
      remove: (key: string) => {
        rows.delete(key);
      },
      getAllKeys: vi.fn(() => [...rows.keys()]),
    },
  };
});
vi.mock("react-native-mmkv", () => ({ createMMKV: () => native }));
import { mobileStorageAsync } from "./mmkvStorage";

beforeEach(() => {
  rows.clear();
  vi.clearAllMocks();
});

it("enumerates the same business MMKV store without touching its records", async () => {
  await mobileStorageAsync.setItem("pending-a", "receipt");
  await mobileStorageAsync.setItem("settings", "retained");
  expect(mobileStorageAsync.readReadingProgressKeys()).toEqual([
    "pending-a",
    "settings",
  ]);
  expect(native.getAllKeys).toHaveBeenCalledTimes(1);
  expect(await mobileStorageAsync.getItem("pending-a")).toBe("receipt");
  expect(await mobileStorageAsync.getItem("settings")).toBe("retained");
  await mobileStorageAsync.removeItem("pending-a");
  expect(mobileStorageAsync.readReadingProgressKeys()).toEqual(["settings"]);
});
