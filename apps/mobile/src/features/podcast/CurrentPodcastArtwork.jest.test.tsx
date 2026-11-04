import React from "react";
import { Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { focusManager } from "@tanstack/react-query";
import type { PodcastEpisode } from "@lumoralingo/api";
import {
  MediaReadCache,
  type MediaCacheChange,
  type MediaReadResult,
} from "@lumoralingo/shared/client-cache";
let mockEpisode: PodcastEpisode | null;
let mockSkiaInitialized = false;
let mockAdmission = { scope: "account-a" as string | null, epoch: 0 };
let mockWarm: MediaReadCache["warm"];
const mockListeners = new Set<(event: MediaCacheChange) => void>();
const mockRead = jest.fn();
const mockLoad = jest.fn();
const mockSnapshot = jest.fn();
const mockReleaseFile = jest.fn();
const mockReleaseImage = jest.fn();
const decodedImage = { width: 512, height: 512, release: mockReleaseImage };

jest.mock("@lumoralingo/store", () => ({
  selectCurrentEpisode: (state: { currentEpisode: PodcastEpisode | null }) =>
    state.currentEpisode,
  usePodcastStore: (selector: (state: object) => unknown) =>
    selector({ currentEpisode: mockEpisode }),
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authService: { getBaseUrl: () => "https://backend.test" },
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileMediaCache: () => mockMediaCache,
}));
const mockMediaCache = {
  getScope: () => mockAdmission.scope,
  getAdmission: () => mockAdmission,
  get warm() {
    return mockWarm;
  },
  read: mockRead,
  subscribe: (listener: (event: MediaCacheChange) => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
};
jest.mock("../../lib/mobileImageResource", () => ({
  createMobileImageResource: async (uri: string) =>
    uri ? { key: uri, fetch: jest.fn() } : null,
}));
jest.mock("expo-image", () => {
  const { View } = require("react-native");
  return {
    Image: Object.assign((props: object) => <View {...props} />, {
      loadAsync: (...args: unknown[]) => mockLoad(...args),
    }),
  };
});
jest.mock("lucide-react-native", () => ({ Headphones: "Headphones" }));
jest.mock("@shopify/react-native-skia", () => {
  mockSkiaInitialized = true;
  return {
    ImageFormat: { PNG: 0 },
    makeImageFromView: (...args: unknown[]) => mockSnapshot(...args),
  };
});

// Load after the probe exists so an eager Skia import cannot escape this check.
const {
  CurrentPodcastArtworkImage,
  CurrentPodcastArtworkProvider,
  useCurrentPodcastArtworkEdgeSource,
}: typeof import("./CurrentPodcastArtwork") = require("./CurrentPodcastArtwork");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function file(
  uri = "file:///cache/client-media/episode.image",
): MediaReadResult {
  return {
    file: { uri, bytes: 1200, release: mockReleaseFile },
    updatedAt: Date.now(),
    source: "disk",
    refreshFailed: false,
  };
}
function EdgeSourceProbe() {
  const source = useCurrentPodcastArtworkEdgeSource(mockEpisode?.id);
  return <Text testID="edge-source">{JSON.stringify(source ?? null)}</Text>;
}
const edgeSource = () =>
  JSON.parse(screen.getByTestId("edge-source").props.children);

function tree(view: "mini" | "full" = "full") {
  return (
    <CurrentPodcastArtworkProvider>
      <EdgeSourceProbe />
      {mockEpisode ? (
        <CurrentPodcastArtworkImage
          key={view}
          episode={mockEpisode}
          testID={view}
        />
      ) : null}
    </CurrentPodcastArtworkProvider>
  );
}
function emit(change: MediaCacheChange) {
  mockWarm.clear();
  for (const listener of mockListeners) listener(change);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEpisode = {
    id: 42,
    image_url: "https://publisher.test/cover.jpg",
  } as PodcastEpisode;
  mockAdmission = { scope: "account-a", epoch: 0 };
  mockWarm = new MediaReadCache({} as never).warm;
  mockListeners.clear();
  mockRead.mockReset().mockImplementation(async () => file());
  mockLoad.mockReset().mockResolvedValue(decodedImage);
  mockSnapshot.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  focusManager.setFocused(undefined);
  mockWarm.clear();
  jest.restoreAllMocks();
});

it("does not acquire artwork or initialize Skia without a current episode", async () => {
  mockEpisode = null;
  render(tree());
  await act(async () => {});
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockLoad).not.toHaveBeenCalled();
  expect(mockSkiaInitialized).toBe(false);
});

it("reopens with the same decoded artwork after a long background stay and warm-tier expiry", async () => {
  const view = render(tree());
  await act(async () => {});
  expect(screen.getByTestId("full").props.source).toBe(decodedImage);
  expect(screen.queryByTestId("full-placeholder")).toBeNull();
  expect(edgeSource().uri).toBe("file:///cache/client-media/episode.image");
  expect(mockRead.mock.calls[0][0].key).toBe(
    "https://backend.test/api/podcast/episode/42/artwork?variant=large",
  );

  view.rerender(tree("mini"));
  expect(screen.getByTestId("mini").props.source).toBe(decodedImage);
  act(() => focusManager.setFocused(false));
  const now = Date.now();
  jest.spyOn(Date, "now").mockReturnValue(now + 10 * 60_000);
  // Even eviction cannot revoke the current playback owner's mounted lease.
  mockWarm.clear();
  const validating = deferred<MediaReadResult>();
  mockRead.mockReturnValueOnce(validating.promise);
  await act(async () => focusManager.setFocused(true));
  const reads = mockRead.mock.calls.length;

  view.rerender(tree("full"));
  expect(screen.getByTestId("full").props.source).toBe(decodedImage);
  expect(screen.queryByTestId("full-placeholder")).toBeNull();
  expect(mockRead).toHaveBeenCalledTimes(reads);
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(mockReleaseImage).not.toHaveBeenCalled();

  await act(async () => validating.resolve(file()));
  view.unmount();
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
  mockWarm.clear();
  expect(mockReleaseFile).toHaveBeenCalled();
});

it.each(["denial", "account ABA"])(
  "withdraws decoded artwork on %s, including when the next file URI is unchanged",
  async (reason) => {
    render(tree());
    await act(async () => {});
    expect(screen.getByTestId("full").props.source).toBe(decodedImage);
    mockLoad.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      if (reason === "denial") {
        emit({ kind: "denied", scope: "account-a" });
      } else {
        mockAdmission = { scope: "account-b", epoch: 1 };
        emit({ kind: "scope", scope: "account-b" });
        mockAdmission = { scope: "account-a", epoch: 2 };
        emit({ kind: "scope", scope: "account-a" });
      }
    });
    expect(screen.getByTestId("full").props.source).not.toBe(decodedImage);
    expect(screen.getByTestId("full-placeholder")).toBeTruthy();
    expect(edgeSource()).toBeNull();
    expect(mockReleaseImage).toHaveBeenCalledTimes(1);
    if (reason === "denial")
      expect(screen.getByTestId("full").props.source).toBeNull();
  },
);

it("releases a late native decode after playback changes instead of showing the previous episode", async () => {
  const old = deferred<typeof decodedImage>();
  mockLoad.mockReturnValueOnce(old.promise);
  const view = render(tree());
  await act(async () => {});
  mockEpisode = { ...mockEpisode!, id: 43 };
  mockRead.mockResolvedValue(file("file:///cache/client-media/next.image"));
  const nextImage = { ...decodedImage, release: jest.fn() };
  mockLoad.mockResolvedValue(nextImage);
  view.rerender(tree());
  await act(async () => {});
  expect(screen.getByTestId("full").props.source).toBe(nextImage);
  await act(async () => old.resolve(decodedImage));
  expect(screen.getByTestId("full").props.source).toBe(nextImage);
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
});

it("shares no-store display bytes with the liquid without native URL loading or retention", async () => {
  mockRead.mockResolvedValue({
    ...file("data:image/webp;base64,AAAA"),
    transient: true,
  });
  const view = render(tree());
  await act(async () => {});
  expect(screen.getByTestId("full").props.cachePolicy).toBe("none");
  expect(edgeSource()).toMatchObject({ kind: "display-bytes", base64: "AAAA" });
  expect(edgeSource().identity).not.toContain("AAAA");
  expect(mockLoad).not.toHaveBeenCalled();
  view.rerender(tree("mini"));
  expect(screen.getByTestId("mini").props.source.uri).toBe(
    "data:image/webp;base64,AAAA",
  );
  expect(mockRead).toHaveBeenCalledTimes(1);
  await act(async () => emit({ kind: "denied", scope: "account-a" }));
  expect(edgeSource()).toBeNull();
  expect(screen.getByTestId("mini").props.source).toBeNull();
  expect(mockLoad).not.toHaveBeenCalled();
  view.unmount();
  expect(mockReleaseFile).toHaveBeenCalled();
});

it("shares a displayed HTTP fallback with the liquid and withdraws it on denial", async () => {
  mockRead.mockRejectedValue(new Error("Disk unavailable"));
  const dispose = jest.fn();
  mockSnapshot.mockResolvedValue({
    encodeToBase64: () => "DISPLAYED_PIXELS",
    dispose,
  });
  render(tree("mini"));
  await act(async () => {});
  expect(screen.getByTestId("mini").props.source.uri).toMatch(/^https:/);
  expect(edgeSource()).toBeNull();

  await act(async () => fireEvent(screen.getByTestId("mini"), "display"));
  expect(edgeSource()).toMatchObject({
    kind: "display-bytes",
    base64: "DISPLAYED_PIXELS",
  });
  expect(mockLoad).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledTimes(1);

  await act(async () => fireEvent(screen.getByTestId("mini"), "display"));
  expect(mockSnapshot).toHaveBeenCalledTimes(1);
  await act(async () => emit({ kind: "denied", scope: "account-a" }));
  expect(edgeSource()).toBeNull();
});

it("discards a late displayed-image snapshot after an account ABA", async () => {
  mockRead.mockRejectedValue(new Error("Disk unavailable"));
  const snapshot = deferred<{
    encodeToBase64(): string;
    dispose(): void;
  }>();
  mockSnapshot.mockReturnValue(snapshot.promise);
  render(tree("mini"));
  await act(async () => {});
  act(() => fireEvent(screen.getByTestId("mini"), "display"));
  await act(async () => {
    mockAdmission = { scope: "account-b", epoch: 1 };
    emit({ kind: "scope", scope: "account-b" });
    mockAdmission = { scope: "account-a", epoch: 2 };
    emit({ kind: "scope", scope: "account-a" });
  });
  const dispose = jest.fn();
  await act(async () =>
    snapshot.resolve({ encodeToBase64: () => "OBSOLETE_PIXELS", dispose }),
  );
  expect(edgeSource()).toBeNull();
  expect(dispose).toHaveBeenCalledTimes(1);
});
