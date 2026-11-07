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

it("finishes the admitted restoration after Home blur without admitting another item", async () => {
  let finish!: (value: MediaResource) => void;
  createResource.mockImplementationOnce(
    () => new Promise((resolve) => (finish = resolve)),
  );
  const controller = new AbortController();
  const preparing = restoreMobileCoverLease(uri, controller.signal);
  await Promise.resolve();
  expect(cache.warm.pending(descriptor)).toBeDefined();
  controller.abort();
  await restoreMobileCoverLease(
    "https://backend.test/next.jpg",
    controller.signal,
  );
  finish(resource);
  await preparing;
  expect(createResource).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  expect(cache.warm.peek(descriptor)?.result.file?.uri).toBe(
    "file:///cover.image",
  );
  cache.warm.clear();
  expect(release).toHaveBeenCalledOnce();
});

it.each(["retire", "denied"])(
  "stops before disk acquisition when hashing outlives %s",
  async (reason) => {
    createResource.mockImplementationOnce(async () => {
      if (reason === "retire") {
        cache.setScope(null);
        cache.setScope("account");
      } else cache.acceptInvalidation("account", "forbidden", resource.key);
      return resource;
    });
    await restoreMobileCoverLease(uri, new AbortController().signal);
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.warm.peek(descriptor)).toBeUndefined();
  },
);

it("does not start late disk work after the preparation budget expires", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: MediaResource) => void;
    createResource.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const preparing = restoreMobileCoverLease(
      uri,
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await preparing;
    finish(resource);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.warm.peek(descriptor)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
