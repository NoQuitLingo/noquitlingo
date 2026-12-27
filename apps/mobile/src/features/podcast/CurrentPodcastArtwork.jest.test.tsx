import React from "react";
import { Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { focusManager } from "@tanstack/react-query";
import type { PodcastEpisode } from "@noquitlingo/api";
import {
  MediaReadCache,
  createMediaDescriptor,
  type MediaCacheChange,
  type MediaReadResult,
} from "@noquitlingo/shared/client-cache";
import {
  preparePodcastArtworkPreview,
  getPodcastArtworkPreview,
} from "./podcastArtworkPreview";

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

jest.mock("@noquitlingo/store", () => ({
  selectCurrentEpisode: (state: { currentEpisode: PodcastEpisode | null }) =>
    state.currentEpisode,
  usePodcastStore: (selector: (state: object) => unknown) =>
    selector({ currentEpisode: mockEpisode }),
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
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

function tree(
  view: "mini" | "full" = "full",
  displayedEpisode: PodcastEpisode | null = mockEpisode,
  previewToken?: string,
) {
  return (
    <CurrentPodcastArtworkProvider>
      <EdgeSourceProbe />
      {displayedEpisode ? (
        <CurrentPodcastArtworkImage
          key={view}
          episode={displayedEpisode}
          previewToken={previewToken}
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

function warmPreview(uri: string, transient = false) {
  const descriptor = createMediaDescriptor(uri, "https://backend.test")!;
  mockWarm
    .remember(descriptor, uri, {
      ...file("file:///cache/thumbnail.image"),
      ...(transient ? { transient: true as const } : {}),
    })
    .file?.release();
  return preparePodcastArtworkPreview(42, uri);
}

it("paints the admitted thumbnail while the matching large cover is pending without replacing it", async () => {
  const episode = mockEpisode!;
  mockEpisode = null;
  const token = warmPreview(
    "https://backend.test/api/podcast/episode/42/artwork?variant=thumb",
  );
  expect(token).toBeDefined();
  const large = deferred<MediaReadResult>();
  mockRead.mockReturnValue(large.promise);
  const view = render(tree("full", episode, token));
  const thumbnail = screen.getByTestId("full");
  expect(thumbnail.props.source.uri).toBe("file:///cache/thumbnail.image");
  expect(screen.getByTestId("full-upgrade").props.source).toBeNull();
  fireEvent(thumbnail, "display");
  await act(async () => large.resolve(file("file:///cache/large.image")));
  expect(screen.getByTestId("full")).toBe(thumbnail);
  expect(thumbnail.props.source.uri).toBe("file:///cache/thumbnail.image");
  const upgrade = screen.getByTestId("full-upgrade");
  expect(upgrade.props.source.uri).toBe("file:///cache/large.image");
  expect(upgrade.props.transition).toBe(0);
  fireEvent(upgrade, "display");
  mockEpisode = episode;
  view.rerender(tree("full", episode, token));
  await act(async () => {});
  expect(screen.getByTestId("full")).toBe(thumbnail);
  expect(screen.queryByTestId("full-placeholder")).toBeNull();
  // A native decode repair can clear the large layer; the preview stays underneath.
  mockRead.mockReturnValue(new Promise(() => {}));
  fireEvent(upgrade, "error");
  await act(async () => {});
  expect(screen.getByTestId("full-upgrade").props.source).toBeNull();
  expect(screen.getByTestId("full")).toBe(thumbnail);
  expect(thumbnail.props.source.uri).toBe("file:///cache/thumbnail.image");
});

it("keeps a selected feed cover instead of swapping to unrelated episode artwork", async () => {
  const episode = mockEpisode!;
  mockEpisode = null;
  const token = warmPreview(
    "https://backend.test/api/podcast/feed/7/artwork?variant=thumb",
  );
  const view = render(tree("full", episode, token));
  const thumbnail = screen.getByTestId("full");
  await act(async () => {});
  expect(thumbnail.props.source.uri).toBe("file:///cache/thumbnail.image");
  expect(screen.queryByTestId("full-upgrade")).toBeNull();
  expect(mockRead).not.toHaveBeenCalled();
  view.rerender(
    tree(
      "full",
      { ...episode, image_url: "https://publisher.test/different.jpg" },
      token,
    ),
  );
  expect(screen.getByTestId("full")).toBe(thumbnail);
});

it("does not turn missing or no-store artwork into a navigation cache", () => {
  const uri =
    "https://backend.test/api/podcast/episode/42/artwork?variant=thumb";
  expect(preparePodcastArtworkPreview(42, uri)).toBeUndefined();
  expect(warmPreview(uri, true)).toBeUndefined();
  const token = warmPreview(uri);
  expect(getPodcastArtworkPreview(42, token)?.uri).toBe(uri);
  expect(getPodcastArtworkPreview(43, token)).toBeUndefined();
  mockAdmission = { scope: "account-b", epoch: 1 };
  expect(getPodcastArtworkPreview(42, token)).toBeUndefined();
  mockAdmission = { scope: "account-a", epoch: 2 };
  expect(getPodcastArtworkPreview(42, token)).toBeUndefined();
});

it.each(["clear", "denial", "account ABA"] as const)(
  "withdraws the preview and ignores late large-image completion after %s",
  async (reason) => {
    const episode = mockEpisode!;
    mockEpisode = null;
    const largeUri =
      "https://backend.test/api/podcast/episode/42/artwork?variant=large";
    const token = warmPreview(
      "https://backend.test/api/podcast/episode/42/artwork?variant=thumb",
    );
    const pending = deferred<MediaReadResult>();
    mockRead
      .mockReturnValueOnce(pending.promise)
      .mockReturnValue(new Promise(() => {}));
    render(tree("full", episode, token));
    await act(async () => {});
    act(() => {
      if (reason === "account ABA") {
        mockAdmission = { scope: "account-b", epoch: 1 };
        emit({ kind: "scope", scope: "account-b" });
        mockAdmission = { scope: "account-a", epoch: 2 };
        emit({ kind: "scope", scope: "account-a" });
      } else {
        emit({
          kind: reason === "clear" ? "invalidate" : "denied",
          scope: "account-a",
          ...(reason === "denial" ? { key: largeUri } : {}),
        });
      }
    });
    await act(async () =>
      pending.resolve(file("file:///cache/obsolete.image")),
    );
    expect(screen.queryByTestId("full")?.props.source ?? null).toBeNull();
    expect(
      screen.queryByTestId("full-upgrade")?.props.source ?? null,
    ).toBeNull();
  },
);

it("does not acquire artwork or initialize Skia without a current episode", async () => {
  mockEpisode = null;
  render(tree());
  await act(async () => {});
  expect(mockRead).not.toHaveBeenCalled();
  expect(mockLoad).not.toHaveBeenCalled();
  expect(mockSkiaInitialized).toBe(false);
});

it.each([false, true])(
  "keeps a painted preview mounted when playback starts or clears (transient: %s)",
  async (transient) => {
    const displayedEpisode = mockEpisode!;
    mockEpisode = null;
    const uri = transient
      ? "data:image/webp;base64,AAAA"
      : "file:///cache/client-media/episode.image";
    mockRead.mockResolvedValue({
      ...file(uri),
      ...(transient ? { transient: true } : {}),
    });
    const view = render(tree("full", displayedEpisode));
    await act(async () => {});
    const image = screen.getByTestId("full");
    fireEvent(image, "display");
    expect(image.props.source.uri).toBe(uri);

    // The session's separate native decode may finish later than the preview.
    mockLoad.mockReturnValue(new Promise(() => {}));
    mockEpisode = displayedEpisode;
    view.rerender(tree("full", displayedEpisode));
    await act(async () => {});
    expect(screen.getByTestId("full") === image).toBe(true);
    expect(image.props.source.uri).toBe(uri);
    expect(image.props.cachePolicy).toBe(transient ? "none" : "memory");
    expect(screen.queryByTestId("full-placeholder")).toBeNull();

    mockEpisode = null;
    view.rerender(tree("full", displayedEpisode));
    expect(screen.getByTestId("full") === image).toBe(true);
    expect(image.props.source.uri).toBe(uri);
  },
);

it.each(["denial", "clear", "account ABA"])(
  "still withdraws a retained preview on %s",
  async (reason) => {
    const displayedEpisode = mockEpisode!;
    mockEpisode = null;
    const view = render(tree("full", displayedEpisode));
    await act(async () => {});
    fireEvent(screen.getByTestId("full"), "display");
    mockLoad.mockReturnValue(new Promise(() => {}));
    mockEpisode = displayedEpisode;
    view.rerender(tree("full", displayedEpisode));
    await act(async () => {});
    const oldDisplay = screen.getByTestId("full").props.onDisplay;
    mockRead.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      if (reason === "account ABA") {
        mockAdmission = { scope: "account-b", epoch: 1 };
        emit({ kind: "scope", scope: "account-b" });
        mockAdmission = { scope: "account-a", epoch: 2 };
        emit({ kind: "scope", scope: "account-a" });
      } else {
        emit({
          kind: reason === "denial" ? "denied" : "invalidate",
          scope: "account-a",
        });
      }
    });
    act(() => oldDisplay());
    expect(screen.getByTestId("full").props.source).toBeNull();
    expect(edgeSource()).toBeNull();
  },
);

it("replaces the preview owner for a different episode and never borrows mismatched playback artwork", async () => {
  const preview = mockEpisode!;
  mockEpisode = null;
  const view = render(tree("full", preview));
  await act(async () => {});
  const image = screen.getByTestId("full");
  mockEpisode = { ...preview, id: 43 };
  const nextImage = { ...decodedImage, release: jest.fn() };
  mockRead.mockResolvedValue(file("file:///cache/client-media/next.image"));
  mockLoad.mockResolvedValue(nextImage);
  view.rerender(tree("full", preview));
  await act(async () => {});
  expect(screen.getByTestId("full") === image).toBe(true);
  expect(image.props.source.uri).toBe(
    "file:///cache/client-media/episode.image",
  );

  view.rerender(tree("full"));
  expect(screen.getByTestId("full") === image).toBe(false);
  expect(screen.getByTestId("full").props.source).toBe(nextImage);
  mockEpisode = preview;
  view.rerender(tree("full", { ...preview, id: 43 }));
  await act(async () => {});
  expect(screen.getByTestId("full").props.source.uri).toBe(
    "file:///cache/client-media/next.image",
  );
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
