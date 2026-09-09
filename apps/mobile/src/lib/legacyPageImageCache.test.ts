import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeLegacyPageImageCache } from "./legacyPageImageCache";

const fixture = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  clear: vi.fn(),
}));
vi.mock("expo-image", () => ({ Image: { clearDiskCache: fixture.clear } }));
vi.mock("./mmkvStorage", () => ({
  mobileStorageAsync: { getItem: fixture.read, setItem: fixture.write },
}));
beforeEach(() => {
  fixture.read.mockReset().mockResolvedValue(null);
  fixture.write.mockReset().mockResolvedValue(undefined);
  fixture.clear.mockReset().mockResolvedValue(true);
});
afterEach(() => vi.useRealTimers());

it("coalesces the one-time Expo disk cleanup and stores only its migration marker", async () => {
  await Promise.all([
    removeLegacyPageImageCache(),
    removeLegacyPageImageCache(),
  ]);
  expect(fixture.clear).toHaveBeenCalledOnce();
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(
    "client-cache:expo-page-images:retired:v1",
    "1",
  );
  fixture.read.mockResolvedValue("1");
  await removeLegacyPageImageCache();
  expect(fixture.clear).toHaveBeenCalledOnce();
});

it("does not mark a missing Android Activity as successful, and retries later", async () => {
  fixture.clear.mockResolvedValueOnce(false);
  await expect(removeLegacyPageImageCache()).rejects.toThrow(
    "cleanup unavailable",
  );
  expect(fixture.write).not.toHaveBeenCalled();
  await removeLegacyPageImageCache();
  expect(fixture.clear).toHaveBeenCalledTimes(2);
  expect(fixture.write).toHaveBeenCalledOnce();
});

it("bounds a stuck native cleanup without marking a late completion as migrated", async () => {
  vi.useFakeTimers();
  let finish!: (value: boolean) => void;
  fixture.clear.mockReturnValue(
    new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
  );
  const operation = removeLegacyPageImageCache();
  const rejected = expect(operation).rejects.toMatchObject({
    name: "RequestTimeoutError",
  });
  await vi.advanceTimersByTimeAsync(5_000);
  await rejected;
  finish(true);
  await Promise.resolve();
  expect(fixture.write).not.toHaveBeenCalled();
});
