import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import CachedImage from "./CachedImage";
import {
  CacheReadError,
  type MediaCacheChange,
  type MediaReadCache,
  type MediaReadResult,
  type MediaResource,
} from "@noquitlingo/shared/client-cache";

const fixture = vi.hoisted(() => ({
  scope: "alice" as string | null,
  listeners: new Set<(event: MediaCacheChange) => void>(),
  read: vi.fn<MediaReadCache["read"]>(),
  intersect: undefined as undefined | ((visible: boolean) => void),
  disconnect: vi.fn(),
  warm: undefined as MediaReadCache["warm"] | undefined,
}));
vi.mock("../lib/webClientCache", async () => {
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
    read: fixture.read,
    subscribe: (listener: (event: MediaCacheChange) => void) => {
      const receive = (event: MediaCacheChange) => {
        if (event.kind === "scope" || event.scope === fixture.scope)
          fixture.warm!.clear(event.kind === "scope" ? undefined : event.key);
        listener(event);
      };
      fixture.listeners.add(receive);
      return () => fixture.listeners.delete(receive);
    },
  };
  return { getWebMediaCache: () => cache };
});
vi.mock("../utils/backendEndpoint", () => ({
  resolveBackendOrigin: () => "https://backend.test",
}));
const uri =
  "https://backend.test/api/content/asset?source_id=epub%3Abook&path=cover.png";
const release = vi.fn();
const cached = (): MediaReadResult => ({
  file: { uri: "blob:local-cover", bytes: 12, release },
  updatedAt: Date.now(),
  source: "disk",
  refreshFailed: false,
});
function loadCover() {
  const image = screen.getByAltText("Cover");
  Object.defineProperties(image, {
    complete: { configurable: true, value: true },
    naturalWidth: { configurable: true, value: 120 },
  });
  fireEvent.load(image);
}
beforeEach(() => {
  fixture.warm?.clear();
  fixture.scope = "alice";
  fixture.listeners.clear();
  fixture.intersect = undefined;
  fixture.disconnect.mockClear();
  fixture.read.mockReset().mockResolvedValue(cached());
  release.mockClear();
  vi.stubGlobal("crypto", {
    subtle: { digest: async () => new Uint8Array(32).buffer },
  });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: unknown[]) => void) {
        fixture.intersect = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe() {}
      disconnect = fixture.disconnect;
    },
  );
});
afterEach(() => {
  fixture.warm?.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["content.revision.changed", true, true],
  ["content.delivery.unsupported", true, false],
  ["content.revision.changed", false, false],
])(
  "reports only managed cover revision conflicts (%s, managed=%s)",
  async (code, managed, recovers) => {
    const onRevisionChanged = vi.fn();
    const onUnavailable = vi.fn();
    const src = managed
      ? "https://backend.test/api/content/delivery/cover/42/cover-thumb?v=old"
      : uri;
    vi.spyOn(authService, "authFetch").mockImplementation(async () =>
      Response.json(
        { error: code },
        { status: 409, headers: { "Cache-Control": "private, no-store" } },
      ),
    );
    fixture.read.mockImplementation(async (resource) => {
      await resource.fetch({
        signal: new AbortController().signal,
        validators: {},
      });
      return cached();
    });
    const view = render(
      <CachedImage
        src={src}
        alt="Cover"
        loading="eager"
        onRevisionChanged={onRevisionChanged}
        onUnavailable={onUnavailable}
      />,
    );
    // The unavailable DOM can commit before its passive effects run.
    await waitFor(() => expect(onUnavailable).toHaveBeenCalledOnce());
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "data-client-media-state",
      "unavailable",
    );
    expect(onRevisionChanged).toHaveBeenCalledTimes(recovers ? 1 : 0);
    expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
    fireEvent(window, new Event("online"));
    expect(fixture.read).toHaveBeenCalledOnce();
    if (recovers) {
      fixture.read.mockResolvedValue(cached());
      view.rerender(
        <CachedImage
          src={src.replace("v=old", "v=new")}
          alt="Cover"
          loading="eager"
          onRevisionChanged={onRevisionChanged}
          onUnavailable={onUnavailable}
        />,
      );
      await waitFor(() =>
        expect(screen.getByAltText("Cover")).toHaveAttribute(
          "src",
          "blob:local-cover",
        ),
      );
      loadCover();
      expect(screen.getByAltText("Cover")).toBeVisible();
      expect(fixture.read).toHaveBeenCalledTimes(2);
      expect(onRevisionChanged).toHaveBeenCalledOnce();
    }
  },
);

it("fetches audiobook covers through fresh auth instead of a tokenized image fallback", async () => {
  const authFetch = vi
    .spyOn(authService, "authFetch")
    .mockResolvedValue(
      new Response(
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]),
        { headers: { "Content-Type": "image/png" } },
      ),
    );
  fixture.read.mockImplementation(async (resource) => {
    await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    return cached();
  });
  const tokenized =
    "https://backend.test/api/content/audiobook/books/rss-book/cover?token=stale-token";

  render(<CachedImage src={tokenized} alt="Cover" loading="eager" />);

  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  expect(authFetch).toHaveBeenCalledOnce();
  expect(authFetch.mock.calls[0]?.[0]).toBe(
    "https://backend.test/api/content/audiobook/books/rss-book/cover",
  );
});

it("admits cold lazy covers only near the viewport and retains a bounded warm lease after unmount", async () => {
  const view = render(<CachedImage src={uri} alt="Cover" />);
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
  expect(screen.getByAltText("Cover")).not.toBeVisible();
  expect(fixture.read).not.toHaveBeenCalled();
  await act(async () => fixture.intersect?.(false));
  expect(fixture.read).not.toHaveBeenCalled();
  await act(async () => fixture.intersect?.(true));
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(screen.getByAltText("Cover")).not.toBeVisible();
  loadCover();
  expect(screen.getByAltText("Cover")).toBeVisible();
  expect(screen.getByAltText("Cover")).toHaveAttribute(
    "data-client-media-source",
    "local",
  );
  view.unmount();
  expect(release).not.toHaveBeenCalled();
  fixture.warm!.clear();
  expect(release).toHaveBeenCalledOnce();
  expect(fixture.disconnect).toHaveBeenCalled();
});

it("releases a podcast admission slot on denial without an image load event or provider fallback", async () => {
  const onSettled = vi.fn();
  const onError = vi.fn();
  render(
    <CachedImage
      src={uri}
      alt="Cover"
      loading="eager"
      onSettled={onSettled}
      onError={onError}
    />,
  );
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  await act(async () => {
    fixture.listeners.forEach((listener) =>
      listener({
        kind: "denied",
        scope: "alice",
        key: "0".repeat(64),
        reason: "forbidden",
      }),
    );
  });
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
  expect(screen.getByAltText("Cover")).not.toBeVisible();
  expect(onSettled).toHaveBeenCalledOnce();
  expect(onError).not.toHaveBeenCalled();
  fireEvent(window, new Event("online"));
  expect(fixture.read).toHaveBeenCalledOnce();
});

it("does not resurrect old account data after the scope is disabled during a refresh", async () => {
  let finish!: (result: MediaReadResult) => void;
  fixture.read.mockImplementation((_resource, options) => {
    options?.onCached?.(cached());
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  render(<CachedImage src={uri} alt="Cover" loading="eager" />);
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  await act(async () => {
    fixture.scope = null;
    fixture.listeners.forEach((listener) =>
      listener({ kind: "scope", scope: null }),
    );
  });
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
  await act(async () => finish(cached()));
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
  expect(release).toHaveBeenCalledTimes(2);
});

it("reuses the loaded cover immediately on a warm route remount without waiting for storage", async () => {
  const props = {
    src: uri,
    alt: "Cover",
    loading: "eager" as const,
    style: { opacity: 0.6, width: 120 },
  };
  const first = render(<CachedImage {...props} />);
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  loadCover();
  expect(screen.getByAltText("Cover")).toBeVisible();
  expect(screen.getByAltText("Cover")).toHaveStyle({
    opacity: "0.6",
    width: "120px",
  });
  first.unmount();

  fixture.read.mockImplementation(() => new Promise(() => undefined));
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
    120,
  );
  render(<CachedImage {...props} loading="lazy" />);
  expect(screen.getByAltText("Cover")).toHaveAttribute(
    "src",
    "blob:local-cover",
  );
  expect(screen.getByAltText("Cover")).toHaveStyle({
    opacity: "0.6",
    width: "120px",
  });
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(screen.getByAltText("Cover")).toHaveAttribute("loading", "eager");
  const image = screen.getByAltText("Cover");
  const mutations: MutationRecord[] = [];
  const observer = new MutationObserver((records) =>
    mutations.push(...records),
  );
  observer.observe(image, { attributes: true, attributeFilter: ["src"] });
  try {
    await act(async () => fixture.intersect?.(true));
    expect(mutations).toHaveLength(0);
  } finally {
    observer.disconnect();
  }
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(screen.getByAltText("Cover")).toHaveStyle({ opacity: "0.6" });
});

it("keeps a mounted lazy warm cover through cache eviction and a later page render", async () => {
  const first = render(<CachedImage src={uri} alt="Cover" loading="eager" />);
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  loadCover();
  first.unmount();
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
    120,
  );
  const view = render(<CachedImage src={uri} alt="Cover" />);
  const image = screen.getByAltText("Cover");
  expect(image).toBeVisible();

  // Later shelf covers exhaust the hot tier; the mounted image owns a
  // separate lease and must not depend on its entry remaining in that tier.
  for (let index = 0; index < 64; index++) {
    fixture
      .warm!.remember(`cover-${index}`, "a".repeat(64), {
        ...cached(),
        file: { uri: `blob:cover-${index}`, bytes: 12, release: vi.fn() },
      })
      .file!.release();
  }
  expect(release).not.toHaveBeenCalled();
  view.rerender(
    <CachedImage src={uri} alt="Cover" className="next-page-loaded" />,
  );
  expect(image).toHaveAttribute("src", "blob:local-cover");
  expect(image).toBeVisible();
  await act(async () => fixture.intersect?.(true));
  expect(image).toHaveAttribute("src", "blob:local-cover");
  expect(image).toBeVisible();
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  view.unmount();
  expect(release).toHaveBeenCalledOnce();
});

it("keeps an undecoded remote fallback hidden and reports its terminal failure", async () => {
  fixture.read.mockResolvedValue({
    ...cached(),
    file: null,
    source: "network",
  });
  const onError = vi.fn();
  render(
    <CachedImage src={uri} alt="Cover" loading="eager" onError={onError} />,
  );
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute("src", uri),
  );
  expect(screen.getByAltText("Cover")).not.toBeVisible();
  fireEvent.error(screen.getByAltText("Cover"));
  expect(onError).toHaveBeenCalledOnce();
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
  expect(screen.getByAltText("Cover")).not.toBeVisible();
});

it("keeps decoded pixels when unchanged disk bytes validate under the same local URI", async () => {
  let finish!: (result: MediaReadResult) => void;
  fixture.read.mockImplementation((_resource, options) => {
    options?.onCached?.({
      ...cached(),
      updatedAt: Date.now() - 2 * 86_400_000,
    });
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  render(<CachedImage src={uri} alt="Cover" loading="eager" />);
  const image = screen.getByAltText("Cover");
  await waitFor(() => expect(image).toHaveAttribute("src", "blob:local-cover"));
  loadCover();
  expect(image).toBeVisible();
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(image, {
    attributes: true,
    attributeFilter: ["src", "style"],
  });
  try {
    await act(async () =>
      finish({
        ...cached(),
        source: "network",
        file: { uri: "blob:local-cover", bytes: 12, release: vi.fn() },
      }),
    );
    expect(image).toHaveAttribute("src", "blob:local-cover");
    expect(image).toBeVisible();
    expect(changes).toHaveLength(0);
  } finally {
    observer.disconnect();
  }
});

it.each(["scope", "invalidate", "denied"] as const)(
  "withdraws decoded pixels on %s after same-file validation",
  async (kind) => {
    let finish!: (result: MediaReadResult) => void;
    fixture.read.mockImplementation((_resource, options) => {
      options?.onCached?.({
        ...cached(),
        updatedAt: Date.now() - 2 * 86_400_000,
      });
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    render(<CachedImage src={uri} alt="Cover" loading="eager" />);
    const image = screen.getByAltText("Cover");
    await waitFor(() =>
      expect(image).toHaveAttribute("src", "blob:local-cover"),
    );
    loadCover();
    await act(async () =>
      finish({
        ...cached(),
        source: "network",
        file: { uri: "blob:local-cover", bytes: 12, release: vi.fn() },
      }),
    );
    expect(image).toBeVisible();
    fixture.read.mockImplementation(() => new Promise(() => undefined));
    await act(async () => {
      if (kind === "scope") fixture.scope = "bob";
      fixture.listeners.forEach((listener) =>
        listener({
          kind,
          scope: fixture.scope,
          ...(kind === "scope" ? {} : { key: "0".repeat(64) }),
        }),
      );
    });
    expect(image).not.toHaveAttribute("src");
    expect(image).not.toBeVisible();
    // Even a queued load from the withdrawn request cannot reveal it again.
    loadCover();
    expect(image).not.toBeVisible();
  },
);

it("hides the replaced image until the new URI has loaded in the same element", async () => {
  const view = render(<CachedImage src={uri} alt="Cover" loading="eager" />);
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  loadCover();
  const image = screen.getByAltText("Cover");
  Object.defineProperties(image, {
    complete: { configurable: true, value: false },
    // A different logical image must not inherit the old decoded bitmap.
    naturalWidth: { configurable: true, value: 120 },
  });
  fixture.read.mockResolvedValue({
    ...cached(),
    file: { ...cached().file!, uri: "blob:replacement" },
  });
  view.rerender(
    <CachedImage
      src={`${uri}&document_revision=new`}
      alt="Cover"
      loading="eager"
    />,
  );
  expect(screen.getByAltText("Cover")).toBe(image);
  expect(image).not.toBeVisible();
  await waitFor(() => expect(image).toHaveAttribute("src", "blob:replacement"));
  expect(image).not.toBeVisible();
  loadCover();
  expect(image).toBeVisible();
});

it("keeps a failed local decode hidden during repair without invoking the terminal error fallback", async () => {
  const onError = vi.fn();
  render(
    <CachedImage src={uri} alt="Cover" loading="eager" onError={onError} />,
  );
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  loadCover();
  const image = screen.getByAltText("Cover");
  Object.defineProperty(image, "naturalWidth", {
    configurable: true,
    value: 0,
  });
  let repair!: (result: MediaReadResult) => void;
  fixture.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        repair = resolve;
      }),
  );
  fireEvent.error(image);
  expect(image).not.toBeVisible();
  await waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(2));
  await act(async () =>
    repair({ ...cached(), file: { ...cached().file!, uri: "blob:repaired" } }),
  );
  expect(image).toHaveAttribute("src", "blob:repaired");
  expect(image).not.toBeVisible();
  loadCover();
  expect(image).toBeVisible();
  expect(onError).not.toHaveBeenCalled();
});

it("reveals an already-complete valid image without waiting for another load event", async () => {
  const complete = vi
    .spyOn(HTMLImageElement.prototype, "complete", "get")
    .mockReturnValue(true);
  const width = vi
    .spyOn(HTMLImageElement.prototype, "naturalWidth", "get")
    .mockReturnValue(120);
  try {
    render(<CachedImage src={uri} alt="Cover" loading="eager" />);
    expect(screen.getByAltText("Cover")).not.toBeVisible();
    await waitFor(() => expect(screen.getByAltText("Cover")).toBeVisible());
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    );
  } finally {
    complete.mockRestore();
    width.mockRestore();
  }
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

it("negotiates managed covers in the ordinary authenticated GET when edge is off", async () => {
  const authFetch = vi
    .spyOn(authService, "authFetch")
    .mockResolvedValue(coverResponse());
  const direct = vi.fn();
  vi.stubGlobal("fetch", direct);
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
    <CachedImage
      src={`${managedCoverUri}&token=stale&local_profile_id=old`}
      alt="Cover"
      loading="eager"
    />,
  );
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  expect(authFetch).toHaveBeenCalledOnce();
  expect(authFetch.mock.calls[0]?.[0]).toBe(managedCoverUri);
  expect(
    new Headers(authFetch.mock.calls[0]?.[1]?.headers).get(
      "X-NoQuitLingo-Accept-Delivery",
    ),
  ).toBe("v3");
  expect(direct).not.toHaveBeenCalled();
});

it("keeps backend auth on the backend and sends only the flight capability to delivery", async () => {
  const authFetch = vi
    .spyOn(authService, "authFetch")
    .mockResolvedValue(coverResolution());
  const edge = vi.fn().mockResolvedValue(coverResponse());
  vi.stubGlobal("fetch", edge);
  fixture.read.mockImplementation(async (resource) => {
    await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    return { ...cached(), transient: true };
  });
  render(<CachedImage src={managedCoverUri} alt="Cover" loading="eager" />);
  await waitFor(() =>
    expect(screen.getByAltText("Cover")).toHaveAttribute(
      "src",
      "blob:local-cover",
    ),
  );
  expect(authFetch).toHaveBeenCalledOnce();
  expect(edge).toHaveBeenCalledOnce();
  const [target, init] = edge.mock.calls[0]!;
  expect(target).toBe("https://delivery.test/v1/read");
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
    referrerPolicy: "no-referrer",
    redirect: "manual",
  });
});

it("never renders a managed raw URL when storage or bounded display is unavailable", async () => {
  fixture.read.mockResolvedValue({
    ...cached(),
    file: null,
    source: "network",
  });
  const onUnavailable = vi.fn();
  render(
    <CachedImage
      src={managedCoverUri}
      alt="Cover"
      loading="eager"
      onUnavailable={onUnavailable}
    />,
  );
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
});

it("rejects a captured managed resource after A-to-B-to-A runtime retirement", async () => {
  let generation = 0;
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const captured = generation;
    return () => captured === generation;
  });
  const authFetch = vi.spyOn(authService, "authFetch");
  let resource!: MediaResource;
  fixture.read.mockImplementation(async (input) => {
    resource = input;
    return cached();
  });
  render(<CachedImage src={managedCoverUri} alt="Cover" loading="eager" />);
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  generation += 2;
  await expect(
    resource.fetch({ signal: new AbortController().signal, validators: {} }),
  ).rejects.toEqual(new CacheReadError("obsolete"));
  expect(authFetch).not.toHaveBeenCalled();
});

it("discards managed bytes when auth retires after headers but before body completion", async () => {
  let active = true;
  vi.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => active);
  let finish!: () => void;
  vi.spyOn(authService, "authFetch").mockImplementation(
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
  render(<CachedImage src={managedCoverUri} alt="Cover" loading="eager" />);
  await waitFor(() => expect(fixture.read).toHaveBeenCalledOnce());
  const result = resource.fetch({
    signal: new AbortController().signal,
    validators: {},
  });
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  active = false;
  finish();
  await expect(result).rejects.toEqual(new CacheReadError("obsolete"));
});
