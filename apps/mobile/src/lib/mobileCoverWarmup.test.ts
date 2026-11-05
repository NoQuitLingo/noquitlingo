import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MediaReadCache,
  createMediaDescriptor,
  type MediaResource,
} from "@lumoralingo/shared/client-cache";
import { restoreMobileCoverLease } from "./mobileCoverWarmup";

let cache: MediaReadCache;
const uri = "https://backend.test/cover.jpg";
const descriptor = createMediaDescriptor(uri, "https://backend.test")!;
const release = vi.fn();
const fetch = vi.fn(async () => {
  throw new Error("Network forbidden");
});
const resource: MediaResource = { key: "a".repeat(64), fetch };
const createResource = vi.fn(async () => resource);
const read = vi.fn(async () => ({
  generation: 0,
  entry: {
    scope: "account",
    key: resource.key,
    fileId: "cover",
    mime: "image/jpeg",
    bytes: 10,
    validatedAt: Date.now(),
    accessedAt: Date.now(),
    retainUntil: Date.now() + 60_000,
  },
  file: { uri: "file:///cover.image", bytes: 10, release },
}));
vi.mock("./mobileClientCache", () => ({ getMobileMediaCache: () => cache }));
vi.mock("./mobileImageResource", () => ({
  createMobileImageResource: () => createResource(),
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authService: { getBaseUrl: () => "https://backend.test" },
}));

beforeEach(() => {
  release.mockClear();
  fetch.mockClear();
  read.mockClear();
  createResource.mockReset().mockResolvedValue(resource);
  // The cache-only path must only read this native boundary, never write/fetch.
  cache = new MediaReadCache({ read } as never);
  cache.setScope("account");
});
afterEach(() => cache.setScope(null));

it("retains only a bounded warm lease, with no network or mounted-view pin", async () => {
  await restoreMobileCoverLease(uri, new AbortController().signal);
  expect(cache.warm.peek(descriptor)?.result.file?.uri).toBe(
    "file:///cover.image",
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(release).not.toHaveBeenCalled();
  await restoreMobileCoverLease(uri, new AbortController().signal);
  expect(read).toHaveBeenCalledOnce();
  cache.warm.clear();
  expect(release).toHaveBeenCalledOnce();
});

it.each(["abort", "retire"])(
  "stops before disk acquisition when hashing outlives %s",
  async (reason) => {
    const controller = new AbortController();
    createResource.mockImplementationOnce(async () => {
      if (reason === "abort") controller.abort();
      else {
        cache.setScope(null);
        cache.setScope("account");
      }
      return resource;
    });
    await restoreMobileCoverLease(uri, controller.signal);
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.warm.peek(descriptor)).toBeUndefined();
  },
);
