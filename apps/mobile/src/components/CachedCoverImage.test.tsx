import React from "react";
import { Platform } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { focusManager } from "@tanstack/react-query";
import { CachedCoverImage } from "./CachedCoverImage";
import { NavCoverImage } from "../features/nav/components/NavCoverImage";
import { ScreenContentActivityContext } from "../navigation/ScreenContentActivityContext";
import {
  CacheReadError,
  type MediaCacheChange,
  type MediaReadCache,
  type MediaReadResult,
  type MediaResource,
} from "@noquitlingo/shared/client-cache";

const fixture = vi.hoisted(() => ({
  scope: "alice" as string | null,
  generation: 0,
  listeners: new Set<(event: MediaCacheChange) => void>(),
  read: vi.fn<MediaReadCache["read"]>(),
  authFetch: vi.fn(),
  fetch: vi.fn(),
  hash: vi.fn(async () => "a".repeat(64)),
  warm: undefined as MediaReadCache["warm"] | undefined,
}));
vi.mock("../lib/mobileClientCache", async () => {
  const { MediaReadCache } = await import("@noquitlingo/shared/client-cache");
  fixture.warm = new MediaReadCache({} as never).warm;
  let admission = { scope: fixture.scope, epoch: 0 };
  const cache = {
    warm: fixture.warm,
    getScope: () => fixture.scope,
    getAdmission: () => {
      if (admission.scope !== fixture.scope)
        admission = { scope: fixture.scope, epoch: admission.epoch + 1 };
      return admission;
    },
    subscribe: (listener: (event: MediaCacheChange) => void) => {
      fixture.listeners.add(listener);
      return () => fixture.listeners.delete(listener);
    },
    read: fixture.read,
  };
  return { getMobileMediaCache: () => cache };
});
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: fixture.hash,
}));
vi.mock("expo/fetch", () => ({ fetch: fixture.fetch }));
vi.mock("@noquitlingo/api", async (load) => ({
  ...(await load<typeof import("@noquitlingo/api")>()),
  authService: {
    getBaseUrl: () => "https://backend.test",
    captureRuntimeGuard: () => {
      const generation = fixture.generation;
      return () => generation === fixture.generation;
    },
    authFetch: fixture.authFetch,
  },
}));

const uri =
  "https://backend.test/api/content/asset?source_id=epub%3Abook&path=cover.png&token=old";
const release = vi.fn();
const originalPlatform = Platform.OS;
const cached = (): MediaReadResult => ({
  file: {
    uri: "file:///cache/client-media/files/cover.image",
    bytes: 12,
    release,
  },
  updatedAt: Date.now(),
  source: "disk",
  refreshFailed: false,
});
const emit = (change: MediaCacheChange) => {
  if (change.kind === "scope" || change.scope === fixture.scope)
    fixture.warm!.clear(change.kind === "scope" ? undefined : change.key);
  fixture.listeners.forEach((listener) => listener(change));
};
beforeEach(() => {
  fixture.warm?.clear();
  fixture.scope = "alice";
  fixture.generation = 0;
  fixture.listeners.clear();
  fixture.read.mockReset();
  fixture.authFetch.mockReset();
  fixture.fetch.mockReset();
  fixture.hash.mockClear();
  release.mockClear();
});
afterEach(() => {
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: originalPlatform,
  });
  focusManager.setFocused(undefined);
  fixture.warm?.clear();
  vi.restoreAllMocks();
});

const neverRead = () => new Promise<MediaReadResult>(() => undefined);
const publicArtworkUri = "https://podcast-cdn.test/show/cover.jpg";
const backendPodcastArtworkUri =
  "https://backend.test/api/podcast/episode/42/artwork?variant=thumb";

it("does not race a recycled row cache lookup with a native remote request", () => {
  fixture.read.mockImplementation(neverRead);
  const view = render(
    <CachedCoverImage testID="cover" source={publicArtworkUri} />,
  );
  expect(screen.getByTestId("cover").props.source).toBeNull();
  const nextArtworkUri = "https://podcast-cdn.test/show/episode.jpg";
  view.rerender(<CachedCoverImage testID="cover" source={nextArtworkUri} />);
  expect(screen.getByTestId("cover").props.source).toBeNull();
});

it("keeps a hidden disk miss silent and admits the image normally on selection", async () => {
  const onError = vi.fn();
  fixture.read.mockResolvedValueOnce({ ...cached(), file: null });
  const view = render(
    <CachedCoverImage
      testID="cover"
      source={publicArtworkUri}
      cacheOnly
      onError={onError}
    />,
  );
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  expect(fixture.read).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ cacheOnly: true }),
  );
  expect(screen.getByTestId("cover").props.source).toBeNull();
  expect(onError).not.toHaveBeenCalled();
  fixture.read.mockResolvedValueOnce(cached());
  view.rerender(
    <CachedCoverImage
      testID="cover"
      source={publicArtworkUri}
      onError={onError}
    />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  expect(fixture.read).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ cacheOnly: false }),
  );
  expect(onError).not.toHaveBeenCalled();
});

it("restores a hidden file without clearing its native source when selected", async () => {
  fixture.read.mockResolvedValueOnce(cached());
  const view = render(
    <CachedCoverImage testID="cover" source={publicArtworkUri} cacheOnly />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  const source = screen.getByTestId("cover").props.source;
  view.rerender(<CachedCoverImage testID="cover" source={publicArtworkUri} />);
  expect(screen.getByTestId("cover").props.source).toEqual(source);
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
});

it.each(
  (["android", "ios"] as const).flatMap((os) =>
    (["disk", "transient", "remote"] as const).map((delivery) => ({
      os,
      delivery,
    })),
  ),
)(
  "keeps the $os Home image and source across visibility changes ($delivery)",
  async ({ os, delivery }) => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    fixture.read.mockResolvedValue({ ...cached(), file: null });
    fixture.read.mockResolvedValueOnce({
      ...cached(),
      ...(delivery === "remote" ? { file: null } : {}),
      ...(delivery === "transient" ? { transient: true } : {}),
    });
    const tree = (active: boolean) => (
      <ScreenContentActivityContext.Provider value={active}>
        <NavCoverImage testID="cover" source={{ uri: publicArtworkUri }} />
      </ScreenContentActivityContext.Provider>
    );
    const view = render(tree(true));
    await waitFor(() =>
      expect(screen.getByTestId("cover").props.source?.uri).toBe(
        delivery === "remote" ? publicArtworkUri : cached().file!.uri,
      ),
    );
    const image = screen.getByTestId("cover");
    const source = image.props.source;
    view.rerender(tree(false));
    await act(async () => {});
    expect(screen.getByTestId("cover")).toBe(image);
    expect(image.props.source).toEqual(source);
    // A retained view may restore locally while hidden, never start a download.
    expect(
      fixture.read.mock.calls
        .slice(1)
        .every(([, options]) => options?.cacheOnly),
    ).toBe(true);
    view.rerender(tree(true));
    expect(screen.getByTestId("cover")).toBe(image);
    expect(image.props.source).toEqual(source);
    expect(release).not.toHaveBeenCalled();

    view.rerender(tree(false));
    act(() => emit({ kind: "denied", scope: "alice", reason: "forbidden" }));
    expect(image.props.source).toBeNull();
    const reads = fixture.read.mock.calls.length;
    view.rerender(tree(true));
    await act(async () => {});
    expect(image.props.source).toBeNull();
    expect(fixture.read).toHaveBeenCalledTimes(reads);
  },
);

it.each(["android", "ios"] as const)(
  "cancels a %s Home cover refresh while hidden without clearing the displayed file",
  async (os) => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    const stale = {
      ...cached(),
      updatedAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
    };
    let signal: AbortSignal | undefined;
    fixture.read.mockImplementation((_resource, options) => {
      if (options?.cacheOnly) return Promise.resolve(stale);
      signal = options?.signal;
      options?.onCached?.(stale);
      return neverRead();
    });
    const tree = (active: boolean) => (
      <ScreenContentActivityContext.Provider value={active}>
        <NavCoverImage testID="cover" source={{ uri: publicArtworkUri }} />
      </ScreenContentActivityContext.Provider>
    );
    const view = render(tree(true));
    await waitFor(() =>
      expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
    );
    const source = screen.getByTestId("cover").props.source;
    expect(signal?.aborted).toBe(false);
    view.rerender(tree(false));
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(screen.getByTestId("cover").props.source).toEqual(source);
    expect(fixture.read).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ cacheOnly: true }),
    );
    view.rerender(tree(true));
    expect(screen.getByTestId("cover").props.source).toEqual(source);
  },
);

it("retires a player's material lease when its admitted cover is withdrawn", async () => {
  const onMaterialArtwork = vi.fn();
  fixture.read.mockResolvedValue(cached());
  const view = render(
    <CachedCoverImage
      testID="cover"
      source={backendPodcastArtworkUri}
      onMaterialArtwork={onMaterialArtwork}
    />,
  );
  await waitFor(() =>
    expect(onMaterialArtwork).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "retained-file",
        uri: "file:///cache/client-media/files/cover.image",
      }),
    ),
  );
  fixture.read.mockImplementation(neverRead);
  view.rerender(
    <CachedCoverImage
      testID="cover"
      source="https://backend.test/api/podcast/episode/99/artwork?variant=thumb"
      onMaterialArtwork={onMaterialArtwork}
    />,
  );
  expect(onMaterialArtwork).toHaveBeenLastCalledWith(undefined);
  expect(screen.getByTestId("cover").props.source).toBeNull();
});

it("uses the scoped file for public backend podcast artwork", async () => {
  fixture.read.mockResolvedValue(cached());
  render(<CachedCoverImage testID="cover" source={backendPodcastArtworkUri} />);
  expect(screen.getByTestId("cover").props.source).toBeNull();
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
});

it.each([
  ["protected backend artwork", uri, undefined],
  [
    "tokenized backend podcast artwork",
    `${backendPodcastArtworkUri}&token=secret`,
    undefined,
  ],
  ["header-bearing artwork", publicArtworkUri, { Authorization: "secret" }],
  [
    "signed external artwork",
    `${publicArtworkUri}?X-Amz-Signature=secret`,
    undefined,
  ],
] as const)("does not eagerly publish %s", (_label, sourceUri, headers) => {
  fixture.read.mockImplementation(neverRead);
  render(
    <CachedCoverImage testID="cover" source={{ uri: sourceUri, headers }} />,
  );
  expect(screen.getByTestId("cover").props.source).toBeNull();
});

it("withdraws public artwork on denial or missing account scope", async () => {
  fixture.read.mockResolvedValue(cached());
  const view = render(
    <CachedCoverImage testID="cover" source={publicArtworkUri} />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  act(() => emit({ kind: "denied", scope: "alice", reason: "forbidden" }));
  expect(screen.getByTestId("cover").props.source).toBeNull();

  view.unmount();
  fixture.scope = null;
  render(<CachedCoverImage testID="cover" source={publicArtworkUri} />);
  expect(screen.getByTestId("cover").props.source).toBeNull();
});

it("displays a scoped local file before refresh and never forwards credentials to local files", async () => {
  let finish!: (result: MediaReadResult) => void;
  fixture.read.mockImplementation((_resource, options) => {
    options?.onCached?.(cached());
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const view = render(
    <CachedCoverImage
      testID="cover"
      source={{ uri, headers: { Authorization: "Bearer old" } }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  const image = screen.getByTestId("cover");
  expect(image.props.source.headers).toBeUndefined();
  expect(image.props.cachePolicy).toBe("memory");
  expect(image.props.recyclingKey).toContain("alice");
  expect(fixture.hash).toHaveBeenCalledWith(
    "SHA-256",
    expect.not.stringContaining("old"),
  );
  await act(async () => {
    finish({ ...cached(), file: null, source: "network" });
  });
  // An optional write producing no local file must not reclaim the held lease
  // or replace it with an authenticated remote fallback.
  expect(screen.getByTestId("cover")).toBe(image);
  expect(image.props.source.uri).toMatch(/^file:/);
  expect(image.props.source.headers).toBeUndefined();
  expect(release).not.toHaveBeenCalled();
  view.unmount();
  fixture.warm!.clear();
  expect(release).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "reuses unchanged image inputs when the final lease has transient=%s",
  async (transient) => {
    const descriptor = vi.spyOn(
      await import("@noquitlingo/shared/client-cache"),
      "createMediaDescriptor",
    );
    let finish!: (result: MediaReadResult) => void;
    fixture.read.mockImplementation((_resource, options) => {
      options?.onCached?.(cached());
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    render(<CachedCoverImage testID="cover" source={publicArtworkUri} />);
    await waitFor(() =>
      expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
    );
    const before = screen.getByTestId("cover").props;
    const classifications = descriptor.mock.calls.length;
    expect(classifications).toBeGreaterThan(0);
    await act(async () => {
      finish({ ...cached(), ...(transient ? { transient: true } : {}) });
    });
    const after = screen.getByTestId("cover").props;
    expect(descriptor).toHaveBeenCalledTimes(classifications);
    expect(after.onDisplay).toBe(before.onDisplay);
    expect(after.onError).toBe(before.onError);
    if (transient) {
      expect(after.source.cacheKey).toBeUndefined();
      expect(after.cachePolicy).toBe("none");
    } else {
      expect(after.source).toBe(before.source);
      expect(after.cachePolicy).toBe("memory");
    }
  },
);

it("does not reuse the previous version's warm descriptor", async () => {
  fixture.read.mockResolvedValueOnce(cached());
  const view = render(
    <CachedCoverImage testID="cover" source={publicArtworkUri} version={1} />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  fixture.read.mockImplementation(neverRead);
  view.rerender(
    <CachedCoverImage testID="cover" source={publicArtworkUri} version={2} />,
  );
  expect(screen.getByTestId("cover").props.source).toBeNull();
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(2));
});

it("keeps a remote fallback painted after long background/screen-off resume, but still withdraws on denial", async () => {
  // Storage/network failure may leave the native online fallback as the only
  // usable cover. Foreground refresh must not publish a null source first.
  fixture.read.mockRejectedValueOnce(new Error("cache unavailable"));
  render(<CachedCoverImage testID="cover" source={uri} />);
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toBe(uri),
  );
  const image = screen.getByTestId("cover");
  const previousSource = image.props.source;
  act(() => focusManager.setFocused(false));
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60 * 60 * 1000);
  fixture.read.mockImplementation(() => new Promise(() => undefined));
  act(() => focusManager.setFocused(true));
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId("cover")).toBe(image);
  expect(image.props.source).toEqual(previousSource);

  act(() => {
    emit({ kind: "denied", scope: "alice", reason: "forbidden" });
  });
  expect(image.props.source).toBeNull();
});

it("restores a warm cover immediately after navigation without hashing or storage", async () => {
  fixture.read.mockResolvedValue(cached());
  const view = render(<CachedCoverImage testID="cover" source={uri} />);
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  const source = screen.getByTestId("cover").props.source;
  view.unmount();
  fixture.read.mockImplementation(() => new Promise(() => undefined));
  render(<CachedCoverImage testID="cover" source={uri} />);
  expect(screen.getByTestId("cover").props.source).toEqual(source);
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(fixture.hash).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
});

it("clears images synchronously on scope change and ignores late old-account files", async () => {
  const lateRelease = vi.fn();
  let finish!: (result: MediaReadResult) => void;
  fixture.read.mockImplementation((_resource, options) => {
    options?.onCached?.(cached());
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  render(<CachedCoverImage testID="cover" source={uri} />);
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  await act(async () => {
    fixture.scope = null;
    emit({ kind: "scope", scope: null });
  });
  expect(screen.getByTestId("cover").props.source).toBeNull();
  await act(async () => {
    finish({
      ...cached(),
      file: { uri: "file:///old", bytes: 12, release: lateRelease },
    });
  });
  expect(screen.getByTestId("cover").props.source).toBeNull();
  expect(lateRelease).toHaveBeenCalledOnce();
});

it("does not fall through authorization denial to a provider URL", async () => {
  const onError = vi.fn();
  fixture.read.mockResolvedValue(cached());
  render(<CachedCoverImage testID="cover" source={uri} onError={onError} />);
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  await act(async () => {
    emit({
      kind: "denied",
      scope: "alice",
      key: "a".repeat(64),
      reason: "forbidden",
    });
  });
  expect(screen.getByTestId("cover").props.source).toBeNull();
  expect(onError).not.toHaveBeenCalled();
  expect(fixture.read).toHaveBeenCalledOnce();
});

it("requests a corrupt local file again, falls back live, then reports one final failure", async () => {
  const onError = vi.fn();
  fixture.read.mockResolvedValue(cached());
  render(<CachedCoverImage testID="cover" source={uri} onError={onError} />);
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  fireEvent(screen.getByTestId("cover"), "error", { error: "decode" });
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  fireEvent(screen.getByTestId("cover"), "error", { error: "decode" });
  expect(screen.getByTestId("cover").props.source.uri).toBe(uri);
  fireEvent(screen.getByTestId("cover"), "error", { error: "raw backend URL" });
  await waitFor(() =>
    expect(onError).toHaveBeenCalledExactlyOnceWith({
      error: "cover_unavailable",
    }),
  );
});

it("keeps explicit local downloads outside the cover cache", () => {
  render(
    <CachedCoverImage
      testID="cover"
      source={{ uri: "file:///downloads/cover.jpg" }}
    />,
  );
  expect(screen.getByTestId("cover").props.source.uri).toBe(
    "file:///downloads/cover.jpg",
  );
  expect(fixture.read).not.toHaveBeenCalled();
});

it("uses fresh authenticated streaming fetch with validators, without URL credentials", async () => {
  let resource!: MediaResource;
  fixture.read.mockImplementation(async (input) => {
    resource = input;
    return cached();
  });
  fixture.authFetch.mockResolvedValue(new Response(null, { status: 304 }));
  render(<CachedCoverImage testID="cover" source={uri} />);
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  const result = await resource.fetch({
    signal: new AbortController().signal,
    validators: { etag: '"v1"' },
  });
  expect(result.status).toBe("not-modified");
  const [url, init, transport] = fixture.authFetch.mock.calls[0];
  expect(url).toBe(
    "https://backend.test/api/content/asset?source_id=epub%3Abook&path=cover.png",
  );
  expect(new Headers(init.headers).get("If-None-Match")).toBe('"v1"');
  fixture.fetch.mockResolvedValue(new Response(null, { status: 304 }));
  await transport(url, init);
  expect(fixture.fetch).toHaveBeenCalledWith(url, init);
});

const managedCoverUri =
  "https://backend.test/api/content/delivery/cover/42/cover-thumb?v=revision-1";
const coverValidator = "a".repeat(64);
const coverBytes = Uint8Array.from(
  atob("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"),
  (character) => character.charCodeAt(0),
);
const coverResponse = () =>
  new Response(coverBytes, {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(coverBytes.length),
      "Cache-Control": "private, no-store",
      ETag: `"${coverValidator}"`,
    },
  });
const coverResolution = () =>
  new Response(
    JSON.stringify({
      version: 1,
      selection: {
        kind: "book-cover",
        item_id: 42,
        variant: "cover-thumb",
        revision: "revision-1",
      },
      validator: coverValidator,
      read: {
        url: "https://delivery.test/v1/read",
        authorization: "capability",
        capability: "synthetic-cover-capability",
        expires_at: Math.floor(Date.now() / 1000) + 120,
      },
      server: {
        url: `/api/content/delivery/read/book-cover/42/cover-thumb?revision=revision-1&validator=${coverValidator}`,
        authorization: "session",
        capability: null,
        expires_at: null,
      },
    }),
    {
      headers: {
        "Content-Type": "application/vnd.noquitlingo.delivery+json",
        "Cache-Control": "private, no-store",
      },
    },
  );

it("uses one negotiated authenticated request and no native cache for managed server covers", async () => {
  fixture.authFetch.mockResolvedValue(coverResponse());
  fixture.read.mockImplementation(async (resource) => {
    const response = await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    expect(response.status).toBe("modified");
    expect(response.cacheable).toBe(false);
    return { ...cached(), transient: true };
  });
  render(
    <CachedCoverImage
      testID="cover"
      source={`${managedCoverUri}&token=old&local_profile_id=old`}
    />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  expect(fixture.authFetch).toHaveBeenCalledOnce();
  const [url, init] = fixture.authFetch.mock.calls[0]!;
  expect(url).toBe(managedCoverUri);
  expect(new Headers(init.headers).get("X-NoQuitLingo-Accept-Delivery")).toBe(
    "v3",
  );
  expect(fixture.fetch).not.toHaveBeenCalled();
  expect(screen.getByTestId("cover").props.cachePolicy).toBe("none");
});

it("uses credential-free streaming transport for the selected capability hop", async () => {
  fixture.authFetch.mockResolvedValue(coverResolution());
  fixture.fetch.mockResolvedValue(coverResponse());
  fixture.read.mockImplementation(async (resource) => {
    await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    return { ...cached(), transient: true };
  });
  render(<CachedCoverImage testID="cover" source={managedCoverUri} />);
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toMatch(/^file:/),
  );
  expect(fixture.authFetch).toHaveBeenCalledOnce();
  expect(fixture.fetch).toHaveBeenCalledOnce();
  const [url, init] = fixture.fetch.mock.calls[0]!;
  expect(url).toBe("https://delivery.test/v1/read");
  const headers = new Headers(init.headers);
  expect(headers.get("X-NoQuitLingo-Delivery-Capability")).toBe(
    "synthetic-cover-capability",
  );
  for (const name of [
    "Authorization",
    "Cookie",
    "X-NoQuitLingo-Local-Profile-Id",
    "X-NoQuitLingo-Accept-Delivery",
  ])
    expect(headers.has(name)).toBe(false);
  expect(init).toMatchObject({
    credentials: "omit",
    redirect: "manual",
    referrerPolicy: "no-referrer",
  });
});

it("settles a managed cover without invoking parent/provider fallback when display bytes are unavailable", async () => {
  fixture.read.mockResolvedValue({
    ...cached(),
    file: null,
    source: "network",
  });
  const onError = vi.fn();
  const onSettled = vi.fn();
  render(
    <CachedCoverImage
      testID="cover"
      source={managedCoverUri}
      onError={onError}
      onSettled={onSettled}
    />,
  );
  await waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
  expect(screen.getByTestId("cover").props.source).toBeNull();
  expect(onError).not.toHaveBeenCalled();
});

it("reports withdrawn artwork without provider fallback and ignores late native display", async () => {
  fixture.read.mockResolvedValue(cached());
  const onError = vi.fn(),
    onUnavailable = vi.fn(),
    onDisplay = vi.fn(),
    onDisplayReset = vi.fn();
  render(
    <CachedCoverImage
      testID="cover"
      source={managedCoverUri}
      onError={onError}
      onUnavailable={onUnavailable}
      onDisplay={onDisplay}
      onDisplayReset={onDisplayReset}
    />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("cover").props.source?.uri).toContain("file:///"),
  );
  const lateDisplay = screen.getByTestId("cover").props.onDisplay;
  fireEvent(screen.getByTestId("cover"), "display");
  onDisplayReset.mockClear();
  await act(async () =>
    emit({ kind: "denied", scope: "alice", reason: "not-found" }),
  );
  expect(screen.getByTestId("cover").props.source).toBeNull();
  expect(onDisplayReset).toHaveBeenCalled();
  expect(onUnavailable).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
  act(() => lateDisplay());
  expect(onDisplay).toHaveBeenCalledOnce();
});

it("cannot start a captured managed resource under a later same-account runtime", async () => {
  let resource!: MediaResource;
  fixture.read.mockImplementation(async (input) => {
    resource = input;
    return cached();
  });
  render(<CachedCoverImage testID="cover" source={managedCoverUri} />);
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  fixture.generation += 2;
  await expect(
    resource.fetch({ signal: new AbortController().signal, validators: {} }),
  ).rejects.toEqual(new CacheReadError("obsolete"));
  expect(fixture.authFetch).not.toHaveBeenCalled();
  expect(fixture.fetch).not.toHaveBeenCalled();
});

it("discards managed bytes completed after the initiating auth runtime retires", async () => {
  let finish!: () => void;
  fixture.authFetch.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(coverBytes);
            finish = () => controller.close();
          },
        }),
        { headers: coverResponse().headers },
      ),
  );
  let resource!: MediaResource;
  fixture.read.mockImplementation(async (input) => {
    resource = input;
    return cached();
  });
  render(<CachedCoverImage testID="cover" source={managedCoverUri} />);
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  const result = resource.fetch({
    signal: new AbortController().signal,
    validators: {},
  });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fixture.generation += 2;
  finish();
  await expect(result).rejects.toEqual(new CacheReadError("obsolete"));
});
