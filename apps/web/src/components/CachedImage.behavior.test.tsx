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
}));
vi.mock("../lib/webClientCache", () => {
  const cache = {
    getScope: () => fixture.scope,
    read: fixture.read,
    subscribe: (listener: (event: MediaCacheChange) => void) => {
      fixture.listeners.add(listener);
      return () => fixture.listeners.delete(listener);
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
beforeEach(() => {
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
afterEach(() => vi.unstubAllGlobals());

it("admits lazy covers only near the viewport and releases cached URI leases on unmount", async () => {
  const view = render(<CachedImage src={uri} alt="Cover" />);
  expect(screen.getByAltText("Cover")).not.toHaveAttribute("src");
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
  expect(screen.getByAltText("Cover")).toHaveAttribute(
    "data-client-media-source",
    "local",
  );
  view.unmount();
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
