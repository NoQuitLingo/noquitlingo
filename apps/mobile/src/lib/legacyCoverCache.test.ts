import { beforeEach, expect, it, vi } from "vitest";
import { removeLegacyCoverCache } from "./legacyCoverCache";

const fixture = vi.hoisted(() => ({
  root: "file:///data/app/cache/" as string | null,
  stat: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("expo-file-system/legacy", () => ({
  get cacheDirectory() {
    return fixture.root;
  },
  getInfoAsync: (...args: unknown[]) => fixture.stat(...args),
  deleteAsync: (...args: unknown[]) => fixture.remove(...args),
}));
beforeEach(() => {
  fixture.root = "file:///data/app/cache/";
  fixture.stat
    .mockReset()
    .mockResolvedValue({ exists: true, isDirectory: true });
  fixture.remove.mockReset().mockResolvedValue(undefined);
});
it("deletes only the exact retired folder, leaving explicit downloads and the cache root alone", async () => {
  await removeLegacyCoverCache();
  expect(fixture.stat).toHaveBeenCalledExactlyOnceWith(
    "file:///data/app/cache/nav-covers/",
  );
  expect(fixture.remove).toHaveBeenCalledExactlyOnceWith(
    "file:///data/app/cache/nav-covers/",
    { idempotent: true },
  );
});
it.each([
  null,
  "https://backend.test/cache/",
  "file:///cache/?q=1",
  "file:///cache",
  "file:///cache/#hash",
])("ignores an invalid cache root: %s", async (root) => {
  fixture.root = root;
  await removeLegacyCoverCache();
  expect(fixture.remove).not.toHaveBeenCalled();
});
it("does not delete a missing folder or an unexpected file", async () => {
  fixture.stat.mockResolvedValueOnce({ exists: false });
  await removeLegacyCoverCache();
  fixture.stat.mockResolvedValueOnce({ exists: true, isDirectory: false });
  await removeLegacyCoverCache();
  expect(fixture.remove).not.toHaveBeenCalled();
});
it("allows cache opening after a cleanup failure and retries later", async () => {
  fixture.remove.mockRejectedValueOnce(new Error("storage unavailable"));
  await expect(removeLegacyCoverCache()).resolves.toBeUndefined();
  await removeLegacyCoverCache();
  expect(fixture.remove).toHaveBeenCalledTimes(2);
});
