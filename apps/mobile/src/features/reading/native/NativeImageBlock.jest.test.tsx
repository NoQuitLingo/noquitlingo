import React from "react";
import { Image, StyleSheet } from "react-native";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { focusManager } from "@tanstack/react-query";
import {
  CacheReadError,
  MediaReadCache,
  PAGE_IMAGE_CACHE_LIMITS,
  type MediaStorage,
} from "@noquitlingo/shared/client-cache";
import { NativeImageBlock } from "./NativeImageBlock";
import { createMobileTransientCover } from "../../../lib/mobileTransientCover";

let mockCache: MediaReadCache;
const mockRelease = jest.fn();
const mockFetch = jest.fn();
const mockResource = jest.fn(async (uri: string) => ({
  key: uri.includes("images/") ? "b".repeat(64) : "a".repeat(64),
  fetch: mockFetch,
  createTransientFile: (bytes: Uint8Array, mime: "image/png") => {
    const file = createMobileTransientCover(bytes, mime)!;
    return {
      ...file,
      release: () => {
        mockRelease();
        file.release();
      },
    };
  },
}));
jest.mock("../../../lib/mobileClientCache", () => ({
  getMobilePageImageCache: () => mockCache,
}));
jest.mock("../../../lib/mobileImageResource", () => ({
  createMobileImageResource: (...args: [string]) => mockResource(...args),
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  authService: { getBaseUrl: () => "https://backend.test" },
}));
const revision = `sha256:${"a".repeat(64)}`;
const imageUrl = `/api/content/delivery/image/42/pages/0?${new URLSearchParams({ revision })}`;
const node = {
  kind: "image" as const,
  nodeId: "image:1",
  blockIndex: 1,
  imagePath: "pages/0",
  alt: "An original page",
  caption: "A caption",
};
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const payload = () => ({
  status: "modified" as const,
  bytes: png,
  mime: "image/png" as const,
  cacheable: false,
});
const press = jest.fn();
const view = (uri = imageUrl) => (
  <NativeImageBlock node={node} imageUrl={uri} onPressImage={press} />
);
let getSize: jest.SpyInstance;
beforeEach(() => {
  mockResource.mockClear();
  mockRelease.mockClear();
  mockFetch.mockReset().mockImplementation(async () => payload());
  press.mockClear();
  const storage: MediaStorage = {
    read: async () => ({ generation: 0, entry: null, file: null }),
    commit: async () => "stored",
    revalidate: async () => "stored",
    invalidate: async () => {},
    usage: async () => ({ entries: 0, bytes: 0 }),
    repair: async () => {},
  };
  mockCache = new MediaReadCache(
    storage,
    () => Date.now(),
    PAGE_IMAGE_CACHE_LIMITS,
  );
  mockCache.setScope("alice");
  focusManager.setFocused(true);
  getSize = jest.spyOn(Image, "getSize").mockImplementation((_uri, success) => {
    success?.(320, 200);
    return Promise.resolve({ width: 320, height: 200 });
  });
});
afterEach(() => {
  cleanup();
  mockCache.dispose();
  focusManager.setFocused(undefined);
  jest.restoreAllMocks();
});
const waitForImage = async () => {
  await waitFor(() =>
    expect(screen.getByTestId("original-image-1").props.source?.uri).toMatch(
      /^data:image\/png/,
    ),
  );
  return screen.getByTestId("original-image-1").props.source.uri;
};

it("does not report acquired bytes or dimensions as rendered readiness", async () => {
  const ready = jest.fn();
  const mounted = render(
    <NativeImageBlock node={node} imageUrl={imageUrl} onReadyChange={ready} />,
  );
  await waitForImage();
  expect(ready).toHaveBeenLastCalledWith(false);
  fireEvent(screen.getByTestId("original-image-1"), "load");
  expect(ready).toHaveBeenLastCalledWith(true);
  mounted.unmount();
  expect(ready).toHaveBeenLastCalledWith(false);
});

it("rejects a retired image callback after A-to-B-to-A and withdraws readiness on failure", () => {
  const ready = jest.fn();
  const image = (url: string) => (
    <NativeImageBlock node={node} imageUrl={url} onReadyChange={ready} />
  );
  const mounted = render(image("https://image.test/a.png"));
  const oldLoad = screen.getByLabelText(node.alt).props.onLoad;
  mounted.rerender(image("https://image.test/b.png"));
  mounted.rerender(image("https://image.test/a.png"));
  act(() => oldLoad());
  expect(ready).not.toHaveBeenCalledWith(true);
  fireEvent(screen.getByLabelText(node.alt), "load");
  expect(ready).toHaveBeenLastCalledWith(true);
  fireEvent(screen.getByLabelText(node.alt), "error");
  expect(ready).toHaveBeenLastCalledWith(false);
});

it("acquires once, probes the owned URI and keeps its lease through enlarged display without copying it to the route", async () => {
  const mounted = render(view());
  expect(getSize).not.toHaveBeenCalled();
  fireEvent.press(screen.getByTestId("image-1"));
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  const uri = await waitForImage();
  expect(getSize).toHaveBeenCalledTimes(1);
  expect(getSize).toHaveBeenCalledWith(
    uri,
    expect.any(Function),
    expect.any(Function),
  );
  expect(
    StyleSheet.flatten(screen.getByTestId("original-image-1").props.style)
      .aspectRatio,
  ).toBe(1.6);
  fireEvent.press(screen.getByTestId("image-1"));
  expect(screen.getByTestId("original-image-preview").props.source).toEqual({
    uri,
  });
  expect(screen.getByTestId("original-image-preview").props.cachePolicy).toBe(
    "none",
  );
  expect(
    screen.getByTestId("original-image-1", { includeHiddenElements: true })
      .props.cachePolicy,
  ).toBe("none");
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockRelease).not.toHaveBeenCalled();
  expect(press).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Close image preview" }));
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  expect(mockRelease).not.toHaveBeenCalled();
  mounted.unmount();
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

it("withdraws the enlarged source and releases it on account A-to-B-to-A even with the same bytes", async () => {
  render(view());
  await waitForImage();
  fireEvent.press(screen.getByTestId("image-1"));
  act(() => {
    mockCache.setScope("bob");
    mockCache.setScope("alice");
  });
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  expect(mockRelease).toHaveBeenCalledTimes(1);
  await waitForImage();
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  expect(mockFetch).toHaveBeenCalledTimes(2);
});

it("never resurrects an enlarged data URI after background/foreground retirement", async () => {
  render(view());
  await waitForImage();
  fireEvent.press(screen.getByTestId("image-1"));
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
});

it("withdraws an open preview on hard clear before replacement work finishes", async () => {
  render(view());
  await waitForImage();
  fireEvent.press(screen.getByTestId("image-1"));
  mockFetch.mockImplementation(() => new Promise(() => {}));
  await act(async () => mockCache.invalidateScope("alice"));
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  expect(screen.getByTestId("original-image-1").props.source).toBeNull();
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

it("retires a preview on exact descriptor change and ignores a late previous dimension callback", async () => {
  let previousDimensions!: (width: number, height: number) => void;
  getSize.mockImplementation(
    (_uri: string, success: typeof previousDimensions) => {
      previousDimensions = success;
    },
  );
  const mounted = render(view());
  await waitForImage();
  const late = previousDimensions;
  fireEvent.press(screen.getByTestId("image-1"));
  mockFetch.mockImplementation(() => new Promise(() => {}));
  mounted.rerender(
    view(
      imageUrl
        .replace("/pages/0", `/images/${"c".repeat(64)}`)
        .replace(encodeURIComponent(revision), "d".repeat(64)),
    ),
  );
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
  expect(mockRelease).toHaveBeenCalledTimes(1);
  act(() => late(9000, 1));
  expect(
    StyleSheet.flatten(screen.getByTestId("original-image-1").props.style)
      .aspectRatio,
  ).toBe(1.6);
  expect(screen.getByTestId("original-image-1").props.source).toBeNull();
});

it("keeps failures out of native URL sinks and provides an explicit image retry", async () => {
  mockFetch.mockRejectedValue(new CacheReadError("forbidden"));
  render(view());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Try image again" }),
    ).toBeTruthy(),
  );
  expect(screen.getByTestId("original-image-1").props.source).toBeNull();
  expect(getSize).not.toHaveBeenCalled();
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  expect(mockFetch).toHaveBeenCalledTimes(1);
  mockFetch.mockResolvedValue(payload());
  fireEvent.press(screen.getByRole("button", { name: "Try image again" }));
  await waitForImage();
  expect(mockFetch).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId("original-image-preview")).toBeNull();
});

it("keeps unadvertised raw dimension probes and the existing press callback unchanged", () => {
  const raw =
    "https://backend.test/api/content/asset?source_id=epub:book:0&path=huge.png&token=legacy";
  render(view(raw));
  expect(getSize).toHaveBeenCalledWith(
    raw,
    expect.any(Function),
    expect.any(Function),
  );
  fireEvent.press(screen.getByTestId("image-1"));
  expect(press).toHaveBeenCalledWith(raw, node.alt, node.caption);
  expect(mockResource).not.toHaveBeenCalled();
  expect(mockFetch).not.toHaveBeenCalled();
});
