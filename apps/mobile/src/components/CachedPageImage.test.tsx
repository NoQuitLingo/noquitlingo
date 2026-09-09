import React from "react";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MediaReadCache,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaEntry,
  type MediaStorage,
} from "@lumoralingo/shared/client-cache";
import { CachedPageImage } from "./CachedPageImage";
import { prefetchMobilePageImage } from "../lib/prefetchMobilePageImage";

const fixture = vi.hoisted(() => ({ fetch: vi.fn(), hash: vi.fn() }));
vi.mock("expo-crypto", async () => {
  const { createHash } = await import("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digestStringAsync: async (_algorithm: string, value: string) => {
      fixture.hash(value);
      return createHash("sha256").update(value).digest("hex");
    },
  };
});
vi.mock("@lumoralingo/api", async (load) => ({
  ...(await load<typeof import("@lumoralingo/api")>()),
  authService: {
    getBaseUrl: () => "https://backend.test/prefix",
    authFetch: fixture.fetch,
  },
}));
let cache: MediaReadCache;
vi.mock("../lib/mobileClientCache", () => ({
  getMobilePageImageCache: () => cache,
}));
const revision = `sha256:${"a".repeat(64)}`;
const uri = `https://backend.test/prefix/api/content/asset?${new URLSearchParams(
  {
    source_id: "comic:book:0",
    path: "pages/0",
    document_revision: revision,
    token: "private-token",
  },
)}`;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
let now: number;
let storage: MediaStorage;
let rows: Map<string, MediaEntry>;
const rowKey = (scope: string, key: string) => JSON.stringify([scope, key]);
const view = () => (
  <CachedPageImage
    testID="page"
    source={{ uri, headers: { Authorization: "Bearer private-token" } }}
  />
);
const reopen = () => {
  cache?.dispose();
  cache = new MediaReadCache(
    storage,
    () => Date.now(),
    PAGE_IMAGE_CACHE_LIMITS,
  );
  cache.setScope("alice");
};
beforeEach(() => {
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  fixture.fetch
    .mockReset()
    .mockImplementation(
      async () => new Response(png, { headers: { ETag: '"page-v1"' } }),
    );
  fixture.hash.mockClear();
  rows = new Map();
  let sequence = 0;
  const generations = new Map<string, number>();
  storage = {
    read: async (scope, key) => {
      const entry = rows.get(rowKey(scope, key)) ?? null;
      return {
        generation: generations.get(scope) ?? 0,
        entry,
        file: entry
          ? {
              uri: `file:///cache/client-page-images/files/${entry.fileId}`,
              bytes: entry.bytes,
              release() {},
            }
          : null,
      };
    },
    commit: async (entry, _bytes, generation) => {
      if (generation !== (generations.get(entry.scope) ?? 0)) return "obsolete";
      rows.set(rowKey(entry.scope, entry.key), {
        ...entry,
        fileId: `${(++sequence).toString(16).padStart(32, "0")}.image`,
      });
      return "stored";
    },
    revalidate: async (entry, generation) => {
      if (generation !== (generations.get(entry.scope) ?? 0)) return "obsolete";
      rows.set(rowKey(entry.scope, entry.key), entry);
      return "stored";
    },
    invalidate: async (scope, key) => {
      generations.set(scope, (generations.get(scope) ?? 0) + 1);
      for (const [id, entry] of rows)
        if (entry.scope === scope && (!key || entry.key === key))
          rows.delete(id);
    },
    usage: async () => ({
      entries: rows.size,
      bytes: [...rows.values()].reduce((sum, row) => sum + row.bytes, 0),
    }),
    repair: async () => {},
  };
  reopen();
});
afterEach(async () => {
  await cleanupAsync();
  cache.dispose();
  vi.restoreAllMocks();
});

it("restores a visited page after owner restart before a held remote response, without a token disk identity", async () => {
  const first = render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
  );
  const saved = screen.getByTestId("page").props.source.uri;
  expect(fixture.fetch.mock.calls[0][0]).not.toContain("private-token");
  expect(JSON.stringify([...rows.values()])).not.toMatch(
    /private-token|https:/,
  );
  expect(fixture.hash.mock.calls[0][0]).not.toContain("private-token");
  await act(async () => first.unmount());
  now += PAGE_IMAGE_CACHE_LIMITS.freshMs + 1;
  reopen();
  let finish!: (response: Response) => void;
  fixture.fetch.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toBe(saved),
  );
  await waitFor(() => expect(fixture.fetch).toHaveBeenCalledOnce());
  const image = screen.getByTestId("page");
  expect(image.props.source.headers).toBeUndefined();
  expect(image.props.source.cacheKey).not.toContain("private-token");
  expect(image.props.cachePolicy).toBe("memory");
  await act(async () => finish(new Response(null, { status: 304 })));
  expect(screen.getByTestId("page").props.source.uri).toBe(saved);
});

it("restores the same page without waiting for the direct-image token, while a remote fallback still requires it", async () => {
  const first = render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
  );
  await act(async () => first.unmount());
  reopen();
  fixture.fetch.mockClear();
  const clean = new URL(uri);
  clean.searchParams.delete("token");
  const restored = render(
    <CachedPageImage testID="page" source={{ uri: clean.href }} />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
  );
  expect(fixture.fetch).not.toHaveBeenCalled();
  await act(async () => restored.unmount());
  await cache.invalidateScope("alice");
  fixture.fetch.mockResolvedValue(new Response(null, { status: 503 }));
  const onError = vi.fn();
  render(
    <CachedPageImage
      testID="page"
      source={{ uri: clean.href }}
      onError={onError}
    />,
  );
  await waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(screen.getByTestId("page").props.source).toBeNull();
});

it("does not let a no-store fallback enter Expo memory or disk caches", async () => {
  fixture.fetch.mockResolvedValue(
    new Response(png, { headers: { "Cache-Control": "no-store" } }),
  );
  render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toBe(uri),
  );
  expect(rows.size).toBe(0);
  expect(screen.getByTestId("page").props.cachePolicy).toBe("none");
  expect(screen.getByTestId("page").props.source.cacheKey).toBeUndefined();
});

it.each([403, 409])(
  "withdraws a cached page after HTTP %s without fallback or an automatic request loop",
  async (status) => {
    const first = render(view());
    await waitFor(() =>
      expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
    );
    await act(async () => first.unmount());
    now += PAGE_IMAGE_CACHE_LIMITS.freshMs + 1;
    reopen();
    fixture.fetch
      .mockReset()
      .mockResolvedValue(new Response("private backend detail", { status }));
    const onError = vi.fn();
    render(
      <CachedPageImage testID="page" source={{ uri }} onError={onError} />,
    );
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(screen.getByTestId("page").props.source).toBeNull();
    await waitFor(() => expect(rows.size).toBe(0));
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith({ error: "page_image_unavailable" });
  },
);

it("coalesces adjacent prefetch with the visible page and retires old-account downloads", async () => {
  let finish!: (response: Response) => void;
  let signal!: AbortSignal;
  fixture.fetch.mockReset().mockImplementation((_url, init) => {
    signal = init.signal;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const prefetch = prefetchMobilePageImage(uri, new AbortController().signal);
  render(view());
  await waitFor(() => expect(fixture.fetch).toHaveBeenCalledOnce());
  const finishOld = finish;
  const oldSignal = signal;
  await act(async () => cache.setScope("bob"));
  expect(oldSignal.aborted).toBe(true);
  await act(async () => finishOld(new Response(png)));
  expect(await prefetch).toBe(false);
  expect([...rows.values()].some((row) => row.scope === "alice")).toBe(false);
  expect(screen.getByTestId("page").props.source?.uri ?? "").not.toMatch(
    /^file:/,
  );
});
