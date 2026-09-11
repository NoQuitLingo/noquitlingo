import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CachedImage from "./CachedImage";
import type {
  MediaCacheChange,
  MediaReadCache,
  MediaReadResult,
} from "@lumoralingo/shared/client-cache";

const fixture = vi.hoisted(() => ({
  scope: "alice" as string | null,
  listeners: new Set<(event: MediaCacheChange) => void>(),
  read: vi.fn<MediaReadCache["read"]>(),
  intersect: undefined as undefined | ((visible: boolean) => void),
  disconnect: vi.fn(),
  warm: undefined as MediaReadCache["warm"] | undefined,
}));
vi.mock("../lib/webClientCache", async () => {
  const { MediaReadCache } = await import("@lumoralingo/shared/client-cache");
  fixture.warm = new MediaReadCache({} as never).warm;
  const cache = {
    warm: fixture.warm,
    getScope: () => fixture.scope,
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
  await act(async () => fixture.intersect?.(true));
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(screen.getByAltText("Cover")).toHaveStyle({ opacity: "0.6" });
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
    naturalWidth: { configurable: true, value: 0 },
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
