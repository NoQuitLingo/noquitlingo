import React from "react";
import type { SegmentedControlProps } from "@expo/ui/community/segmented-control";
import { Platform, StyleSheet, type ViewStyle } from "react-native";
import { createCurrentActivityTestProbe } from "@noquitlingo/shared/current-activity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { ApiError, authService, contentProgressApi } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  type MediaCacheChange,
  type MediaReadCache,
} from "@noquitlingo/shared/client-cache";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import { retainedManifestHeaders } from "../../../../../packages/shared/src/hooks/testing/retainedManifest";
const readerScope = createCacheScope("https://test", "reader-account");
const otherScope = createCacheScope("https://test", "other-account");
let business: MobileLocalFixture;
import {
  act,
  cleanupAsync,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";

const COMIC_READER_OCR_FLOW_TIMEOUT_MS = 10_000;
const activityProbe = createCurrentActivityTestProbe();
const bookmarks = vi.hoisted(() => new Map<string, string>());
vi.mock("../../lib/mobilePageProgress", async () => {
  const { createPageProgressStore } = await import("@noquitlingo/shared");
  return {
    mobilePageProgressStore: createPageProgressStore({
      getItem: (key: string) => bookmarks.get(key) ?? null,
      setItem: (key: string, raw: string) => {
        bookmarks.set(key, raw);
      },
      keys: () => [...bookmarks.keys()],
    }),
  };
});
const mobileStorageAsync = vi.hoisted(() => ({
  getItem: vi.fn().mockResolvedValue(null),
  setItem: vi.fn().mockResolvedValue(undefined),
  removeItem: vi.fn().mockResolvedValue(undefined),
}));
const highlightStateMocks = vi.hoisted(() => ({
  studyWordSet: new Set<string>(),
  studyPhraseSet: new Set<string>(),
  wordbookWordSet: new Set<string>(),
  wordbookPhraseSet: new Set<string>(),
  masteredWordSet: new Set<string>(),
  masteredPhraseSet: new Set<string>(),
}));
const comicWorkletMocks = vi.hoisted(() => ({
  scheduleOnRN: vi.fn(
    (callback: (...args: unknown[]) => unknown, ...args: unknown[]) =>
      callback(...args),
  ),
}));
const comicAnimationMocks = vi.hoisted(() => ({
  withSpring: vi.fn(<T,>(value: T) => value),
  withTiming: vi.fn(
    <T,>(value: T, _config?: unknown, callback?: (finished: boolean) => void) =>
      value,
  ),
}));

vi.hoisted(() => {
  vi.stubGlobal("__DEV__", true);
  process.env.EXPO_OS = "ios";
  vi.stubGlobal("expo", {
    EventEmitter: class MockExpoEventEmitter {},
  });
});

vi.mock("expo-crypto", () => ({
  randomUUID: vi.fn(() => "test-uuid"),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: vi.fn(async () => "a".repeat(64)),
}));

vi.mock("react-native-worklets", () => ({
  scheduleOnRN: comicWorkletMocks.scheduleOnRN,
}));

vi.mock("react-native-reanimated", async () => ({
  ...(await import("../../test/reactNativeReanimatedMock")),
  withSpring: comicAnimationMocks.withSpring,
  withTiming: comicAnimationMocks.withTiming,
}));

const comicReaderMocks = vi.hoisted(() => ({
  back: vi.fn(),
  replace: vi.fn(),
  getComicBundle: vi.fn(),
  getComicProgress: vi.fn(),
  getComicOcrStatus: vi.fn(),
  scanComicOcrPage: vi.fn(),
  getPdfBundle: vi.fn(),
  getPdfProgress: vi.fn(),
  getPdfOcrStatus: vi.fn(),
  scanPdfOcrPage: vi.fn(),
  apiGet: vi.fn(),
  authFetch: vi.fn(),
  accessToken: "image-token",
  refreshAccessToken: vi.fn(),
  openLookup: vi.fn(),
  closeInspector: vi.fn(),
  changeExplainStyle: vi.fn(),
  DictionaryModal: vi.fn((_props: any) => null),
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useIsFocused: () => true,
  useFocusEffect: vi.fn(),
  useRouter: () => ({
    back: comicReaderMocks.back,
    canGoBack: () => true,
    replace: comicReaderMocks.replace,
  }),
}));

vi.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync,
}));

vi.mock("@expo/ui/community/segmented-control", async () => {
  const { Pressable, Text, View } = await import("react-native");

  return {
    default: ({
      values,
      selectedIndex,
      onChange,
      testID,
    }: SegmentedControlProps) => (
      <View testID={testID}>
        {values?.map((value, selectedSegmentIndex) => (
          <Pressable
            accessible
            accessibilityLabel={value}
            accessibilityRole="button"
            accessibilityState={{
              selected: selectedIndex === selectedSegmentIndex,
            }}
            key={value}
            onPress={() =>
              onChange?.({ nativeEvent: { selectedSegmentIndex, value } })
            }
          >
            <Text>{value}</Text>
          </Pressable>
        ))}
      </View>
    ),
  };
});

vi.mock(
  "./AndroidComicReaderSegments",
  () => import("./AndroidComicReaderSegments.android"),
);

vi.mock("@expo/ui", async () => {
  const { View } = await import("react-native");
  return { Host: View };
});

vi.mock("@expo/ui/jetpack-compose", async () => {
  const { Pressable, Text, View } = await import("react-native");
  const SegmentedButton = Object.assign(
    ({
      children,
      onClick,
      selected,
    }: React.PropsWithChildren<{ onClick: () => void; selected: boolean }>) => (
      <Pressable
        accessible
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        onPress={onClick}
      >
        {children}
      </Pressable>
    ),
    { Label: View },
  );
  return { SegmentedButton, SingleChoiceSegmentedButtonRow: View, Text };
});

vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  defaultMinSize: vi.fn(),
  fillMaxWidth: vi.fn(),
  height: vi.fn(),
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ChevronLeft: Icon,
    ChevronRight: Icon,
    MoreHorizontal: Icon,
    RefreshCw: Icon,
    SlidersHorizontal: Icon,
    X: Icon,
  };
});

vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  apiGet: comicReaderMocks.apiGet,
  authFetch: comicReaderMocks.authFetch,
  contentProgressApi: {
    postActivity: vi.fn().mockResolvedValue({ status: "ok" }),
    putProgress: vi.fn().mockResolvedValue({
      source_type: "comic",
      source_id: "comic:book-one:0",
      anchor: { kind: "page", index: 0 },
      updated_at: "2026-06-10T00:00:00Z",
    }),
  },
  localStorageAdapter: {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
}));

let cache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let queries: ReturnType<typeof createClientReadQueryClient>;
const pageImageRead = vi.fn<MediaReadCache["read"]>();
const pageImageReader = {
  getScope: () => cache.getScope(),
  getAdmission: () => cache.getAdmission(),
  subscribe: (listener: (event: MediaCacheChange) => void) =>
    cache.subscribe((event) => {
      if (event.kind === "scope")
        listener({ kind: "scope", scope: event.scope });
    }),
  read: pageImageRead,
};
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
  getMobilePageImageCache: () => pageImageReader,
}));

vi.mock("@noquitlingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/shared")>()),
  createVisualTextRegionActivityContribution: vi.fn((surface) => surface),
  notifyContentProgressChanged: vi.fn(),
}));

vi.mock("../../lib/activeWordbookSnapshot", () => ({
  useEffectiveHighlightSets: () => highlightStateMocks,
}));

vi.mock("../../components/DictionaryModal", () => ({
  DictionaryModal: comicReaderMocks.DictionaryModal,
}));

vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({
    selectedWord: "hello",
    inspectorData: { word: "hello", found: true },
    isInspecting: false,
    isExplaining: false,
    contextExplanation: "explanation",
    currentSentenceContext: "Hello from OCR",
    isPhrase: false,
    explainStyle: "default",
    contextualLookupSession: null,
    conversation: undefined,
    openLookup: comicReaderMocks.openLookup,
    closeInspector: comicReaderMocks.closeInspector,
    changeExplainStyle: comicReaderMocks.changeExplainStyle,
  }),
}));

vi.mock("../../utils/ttsAudio", () => ({
  TtsPlaybackSession: class MockTtsPlaybackSession {
    play = vi.fn(async () => undefined);
    stop = vi.fn(async () => undefined);
  },
}));

vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: comicReaderMocks.trackEvent,
  trackScreenView: comicReaderMocks.trackScreenView,
}));

vi.mock("./useComicImageAuthToken", () => ({
  useComicImageAuthToken: () => ({
    accessToken: comicReaderMocks.accessToken,
    refreshAccessToken: comicReaderMocks.refreshAccessToken,
  }),
}));

vi.mock("./comicApi", () => ({
  getComicBundle: comicReaderMocks.getComicBundle,
  getComicProgress: comicReaderMocks.getComicProgress,
  getComicOcrStatus: comicReaderMocks.getComicOcrStatus,
  scanComicOcrPage: comicReaderMocks.scanComicOcrPage,
  getPdfBundle: comicReaderMocks.getPdfBundle,
  getPdfProgress: comicReaderMocks.getPdfProgress,
  getPdfOcrStatus: comicReaderMocks.getPdfOcrStatus,
  scanPdfOcrPage: comicReaderMocks.scanPdfOcrPage,
}));

const PDF_DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;
const COMIC_DOCUMENT_REVISION = `sha256:${"b".repeat(64)}`;

// HTTP fixtures use the current dense manifest protocol; blocks remain convenient
// page fixtures for the geometry/OCR cases below, not a second production loader.
function manifestFixture(
  payload: typeof comicBundle & { metadata?: Record<string, unknown> },
  sourceId: string,
) {
  const pageRefs = payload.blocks.map((page) => ({
    index: page.page_index,
    asset_path: page.image_path,
    width: page.image_width,
    height: page.image_height,
  }));
  return {
    ...payload,
    id: sourceId,
    metadata: {
      ...payload.metadata,
      document_revision:
        payload.metadata?.document_revision ?? COMIC_DOCUMENT_REVISION,
      page_count: pageRefs.length,
      page_refs: pageRefs,
    },
  };
}

const comicBundle = {
  id: "book-one",
  source_type: "comic" as const,
  title: "Book One",
  blocks: [
    {
      type: "image",
      page_index: 0,
      image_path: "pages/0",
      image_width: 1200,
      image_height: 1800,
      alt: "Page 1",
    },
  ],
};

const threePageComic = () => ({
  ...comicBundle,
  blocks: Array.from({ length: 3 }, (_, index) => ({
    ...comicBundle.blocks[0],
    page_index: index,
    image_path: `pages/${index}`,
  })),
});

async function settleSaveTimer() {
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 1_050)));
}

const readyOcrResponse = {
  status: "ready" as const,
  source_id: "comic:book-one:0",
  target: { kind: "page" as const, id: "0", index: 0 },
  result: {
    source_type: "comic",
    source_id: "comic:book-one:0",
    document_revision: COMIC_DOCUMENT_REVISION,
    target: { kind: "page" as const, id: "0", index: 0 },
    status: "ready" as const,
    image_width: 1200,
    image_height: 1800,
    coordinate_space: "original_image_pixels" as const,
    coordinate_unit: "pixel" as const,
    geometry_backprojected: true,
    regions: [
      {
        id: "region-1",
        text: "Hello from OCR",
        reading_order: 0,
        bbox: { x: 120, y: 180, width: 360, height: 90 },
        confidence: 0.92,
        geometry_quality: "provider" as const,
        geometry_source: "line_detector" as const,
      },
    ],
  },
};

const smallHeightOcrResponse = {
  ...readyOcrResponse,
  result: {
    ...readyOcrResponse.result,
    regions: [
      {
        ...readyOcrResponse.result.regions[0],
        bbox: { x: 120, y: 0, width: 360, height: 30 },
      },
    ],
  },
};

const multilineOcrResponse = {
  ...readyOcrResponse,
  result: {
    ...readyOcrResponse.result,
    regions: [
      {
        ...readyOcrResponse.result.regions[0],
        text: "SHIVER MY\nMIZZEN MAST\nBUT HE'S A RUM UN",
      },
    ],
  },
};

describe("ComicReaderScreen OCR", () => {
  const originalPlatform = Platform.OS;
  const renderReaderAndFlushEffects = async (element: React.ReactElement) => {
    const rendered = renderWithProviders(
      <QueryClientProvider client={queries.client}>
        {element}
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByText("Loading comics…")).toBeNull();
      expect(screen.queryByText("Loading PDF…")).toBeNull();
    });
    return rendered;
  };

  afterEach(async () => {
    await cleanupAsync();
    queries.dispose();
    cache.dispose();
    business.dispose();
    Platform.OS = originalPlatform;
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    bookmarks.clear();
    const remote = new Map<string, Record<string, unknown>>();
    let version = 1;
    pageImageRead.mockReset().mockImplementation(async () => ({
      file: null,
      updatedAt: Date.now(),
      source: "network",
      refreshFailed: false,
    }));
    storage = createMemoryCacheStorage();
    cache = new ClientReadCache(storage);
    cache.setScope(readerScope);
    business = await createMobileLocalFixture(cache);
    business.runtime.setAvailable(true);
    queries = createClientReadQueryClient(cache);
    activityProbe.clear();
    highlightStateMocks.studyWordSet = new Set();
    highlightStateMocks.studyPhraseSet = new Set();
    highlightStateMocks.wordbookWordSet = new Set();
    highlightStateMocks.wordbookPhraseSet = new Set();
    highlightStateMocks.masteredWordSet = new Set();
    highlightStateMocks.masteredPhraseSet = new Set();
    Object.values(comicReaderMocks).forEach((value) => {
      if (typeof value === "function" && "mockReset" in value) {
        value.mockReset();
      }
    });
    comicReaderMocks.getComicBundle.mockResolvedValue(comicBundle);
    comicReaderMocks.getComicProgress.mockResolvedValue({
      source_type: "comic",
      source_id: "comic:book-one:0",
      anchor: { kind: "page", index: 0 },
      updated_at: "2026-06-10T00:00:00Z",
    });
    comicReaderMocks.getComicOcrStatus.mockResolvedValue(readyOcrResponse);
    comicReaderMocks.scanComicOcrPage.mockResolvedValue(readyOcrResponse);
    comicReaderMocks.getPdfBundle.mockResolvedValue({
      ...comicBundle,
      id: "pdf-one",
      source_type: "pdf",
      title: "PDF One",
      metadata: { document_revision: PDF_DOCUMENT_REVISION },
    });
    comicReaderMocks.getPdfProgress.mockResolvedValue({
      source_type: "pdf",
      source_id: "pdf:pdf-one:0",
      anchor: { kind: "page", index: 0 },
      updated_at: "2026-06-10T00:00:00Z",
    });
    const readyPdfOcrResponse = {
      ...readyOcrResponse,
      source_id: "pdf:pdf-one:0",
      source_type: "pdf",
      target: { kind: "page" as const, id: "0", index: 0 },
      result: {
        ...readyOcrResponse.result,
        source_type: "pdf",
        source_id: "pdf:pdf-one:0",
        document_revision: PDF_DOCUMENT_REVISION,
      },
    };
    comicReaderMocks.getPdfOcrStatus.mockResolvedValue(readyPdfOcrResponse);
    comicReaderMocks.scanPdfOcrPage.mockResolvedValue(readyPdfOcrResponse);
    comicReaderMocks.apiGet.mockImplementation(
      () => new Promise(() => undefined),
    );
    comicReaderMocks.authFetch.mockImplementation(
      async (path: string, init?: RequestInit) => {
        if (path === "/api/content/progress/sync") {
          const value = JSON.parse(init!.body as string);
          const result = await contentProgressApi.putProgress(value);
          const response = {
            ...result,
            is_completed: Boolean(
              value.is_completed || remote.get(value.source_id)?.is_completed,
            ),
            progress_version: String(++version).padStart(64, "0"),
          };
          remote.set(value.source_id, response);
          return Response.json(response);
        }
        const url = new URL(path, "https://test");
        const sourceId = url.searchParams.get("source_id")!;
        if (url.pathname === "/api/content/local-manifest") {
          const payload = await (
            sourceId.startsWith("pdf:")
              ? comicReaderMocks.getPdfBundle
              : comicReaderMocks.getComicBundle
          )(sourceId);
          const manifest = manifestFixture(payload, sourceId);
          const revision = manifest.metadata.document_revision;
          if (typeof revision !== "string")
            throw new Error("Invalid fixture revision");
          return Response.json(manifest, {
            headers: retainedManifestHeaders(sourceId, revision),
          });
        }
        if (url.pathname === "/api/content/progress") {
          const revision = url.searchParams.get("document_revision");
          const payload = await (
            sourceId.startsWith("pdf:")
              ? comicReaderMocks.getPdfProgress
              : comicReaderMocks.getComicProgress
          )(sourceId, revision);
          return Response.json({
            ...payload,
            progress_version: String(version).padStart(64, "0"),
            ...remote.get(sourceId),
            document_revision: revision,
          });
        }
        return new Response(null, { status: 503 });
      },
    );
    vi.mocked(contentProgressApi.putProgress)
      .mockReset()
      .mockImplementation(async (request) => ({
        ...request,
        anchor: request.anchor ?? null,
        document_revision: request.document_revision ?? null,
        updated_at: null,
        is_completed: false,
        completed_at: null,
      }));
    vi.mocked(contentProgressApi.postActivity).mockClear();
    comicReaderMocks.accessToken = "image-token";
    mobileStorageAsync.getItem.mockReset();
    mobileStorageAsync.setItem.mockReset();
    mobileStorageAsync.getItem.mockResolvedValue(null);
    mobileStorageAsync.setItem.mockResolvedValue(undefined);
    comicAnimationMocks.withSpring.mockClear();
    comicAnimationMocks.withTiming.mockClear();
    comicWorkletMocks.scheduleOnRN.mockClear();
  });

  it.each(["ready", "refresh-pending"])(
    "renders an owned local page through the actual reader when the image token is %s",
    async (tokenState) => {
      vi.spyOn(authService, "getBaseUrl").mockReturnValue("https://test");
      comicReaderMocks.accessToken =
        tokenState === "ready" ? "image-token" : "";
      const { default: Reader } = await import("./ComicReaderScreen");
      pageImageRead.mockResolvedValue({
        file: {
          uri: "file:///cache/client-page-images/files/owned.image",
          bytes: 12,
          release() {},
        },
        updatedAt: Date.now(),
        source: "disk",
        refreshFailed: false,
      });
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      await waitFor(() =>
        expect(
          screen.getByTestId("visual-page-image").props.source?.uri,
        ).toMatch(/^file:/),
      );
      expect(pageImageRead).toHaveBeenCalled();
      const image = screen.getByTestId("visual-page-image");
      expect(image.props.source.headers).toBeUndefined();
      expect(image.props.cachePolicy).toBe("memory");
      expect(image.props.source.cacheKey).not.toContain("image-token");
    },
  );

  it("threads actual original-image metadata to display and suppresses raw status probes on terminal failure", async () => {
    vi.spyOn(authService, "getBaseUrl").mockReturnValue("https://test");
    const delivery = `/api/content/delivery/image/42/pages/0?${new URLSearchParams({ revision: COMIC_DOCUMENT_REVISION })}`;
    comicReaderMocks.getComicBundle.mockResolvedValue({
      ...comicBundle,
      metadata: { image_delivery_urls: { "pages/0": delivery } },
    });
    const fetchImage = vi
      .spyOn(authService, "authFetch")
      .mockImplementation(async (url, init) => {
        expect(url).toBe(`https://test${delivery}`);
        expect(
          new Headers(init?.headers).get("X-NoQuitLingo-Accept-Delivery"),
        ).toBe("v2");
        return new Response(null, { status: 403 });
      });
    pageImageRead.mockImplementation(async (resource) => {
      await resource.fetch({
        signal: new AbortController().signal,
        validators: {},
      });
      throw new Error("Expected terminal denial");
    });
    const { default: Reader } = await import("./ComicReaderScreen");
    await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
    await waitFor(() => expect(fetchImage).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.queryByTestId("visual-page-image")).toBeNull(),
    );
    expect(
      comicReaderMocks.authFetch.mock.calls.some(([url]) =>
        String(url).includes("/api/content/asset"),
      ),
    ).toBe(false);
  });

  it("keeps the light visual reader canvas and loading overlay on the reading palette", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    const rootStyle = StyleSheet.flatten(
      screen.getByTestId("visual-page-reader-root").props.style,
    ) as Record<string, unknown>;
    const canvasStyle = StyleSheet.flatten(
      screen.getByTestId("visual-page-reader-canvas").props.style,
    ) as Record<string, unknown>;
    const backdropStyle = StyleSheet.flatten(
      (await screen.findByTestId("visual-page-loading-backdrop")).props.style,
    ) as Record<string, unknown>;
    const loadingCardStyle = StyleSheet.flatten(
      screen.getByTestId("visual-page-loading-card").props.style,
    ) as Record<string, unknown>;

    expect(rootStyle.backgroundColor).toBe(
      colorTokensByTheme.light.surface.canvas,
    );
    expect(canvasStyle.backgroundColor).toBe(
      colorTokensByTheme.light.surface.canvas,
    );
    expect(backdropStyle.backgroundColor).toBe(
      colorTokensByTheme.light.surface.canvas,
    );
    expect(loadingCardStyle.backgroundColor).toBe(
      colorTokensByTheme.light.surface.card,
    );

    await act(async () => {
      screen.getByTestId("visual-page-image").props.onLoad({
        source: { width: 1200, height: 1800 },
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("visual-page-loading-backdrop")).toBeNull();
    });
  });

  it("uses the same comic document revision for page images and OCR", async () => {
    const revision = `sha256:${"c".repeat(64)}`;
    comicReaderMocks.getComicBundle.mockResolvedValue({
      ...comicBundle,
      metadata: { document_revision: revision },
    });
    comicReaderMocks.getComicOcrStatus.mockResolvedValue({
      ...readyOcrResponse,
      result: { ...readyOcrResponse.result, document_revision: revision },
    });
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");
    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);
    await waitFor(() => {
      expect(comicReaderMocks.getComicOcrStatus).toHaveBeenCalledWith(
        "comic:book-one:0",
        0,
        revision,
        expect.objectContaining({ onCached: expect.any(Function) }),
      );
    });
    expect(screen.getByTestId("visual-page-image").props.source.uri).toContain(
      `document_revision=${encodeURIComponent(revision)}`,
    );
  });

  it("commits exactly one navigation in each swipe direction", async () => {
    comicReaderMocks.getComicBundle.mockResolvedValueOnce({
      ...comicBundle,
      blocks: [
        comicBundle.blocks[0],
        {
          type: "image",
          page_index: 1,
          image_path: "pages/1",
          image_width: 1200,
          image_height: 1800,
          alt: "Page 2",
        },
      ],
    });
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    const swipeSurface = await screen.findByTestId("comic-page-swipe-surface");
    const composedGesture = swipeSurface.props.gesture as {
      __gestures: Array<{
        __handlers: {
          onStart?: () => void;
          onUpdate: (event: { translationX: number }) => void;
          onEnd: (event: {
            translationX: number;
            translationY: number;
            velocityX: number;
          }) => void;
          onFinalize?: () => void;
        };
        __type: string;
      }>;
    };
    const pageSwipeGesture = composedGesture.__gestures.at(-1);

    expect(pageSwipeGesture?.__type).toBe("Pan");
    comicAnimationMocks.withSpring.mockClear();
    comicAnimationMocks.withTiming.mockClear();
    act(() => {
      pageSwipeGesture?.__handlers.onStart?.();
      pageSwipeGesture?.__handlers.onUpdate({ translationX: -72 });
      pageSwipeGesture?.__handlers.onEnd({
        translationX: -72,
        translationY: 4,
        velocityX: -200,
      });
      pageSwipeGesture?.__handlers.onFinalize?.();
    });

    expect(comicAnimationMocks.withTiming).toHaveBeenCalledTimes(1);
    expect(comicAnimationMocks.withSpring).not.toHaveBeenCalled();
    const finishAnimation = comicAnimationMocks.withTiming.mock.calls[0]?.[2];
    expect(finishAnimation).toEqual(expect.any(Function));
    act(() => {
      finishAnimation?.(true);
    });
    expect(comicWorkletMocks.scheduleOnRN).toHaveBeenCalledTimes(1);
    expect(comicWorkletMocks.scheduleOnRN.mock.calls[0]?.[1]).toBe(1);
    expect(comicAnimationMocks.withSpring).not.toHaveBeenCalled();

    fireEvent.press(screen.getByLabelText("Show comic controls"));
    fireEvent.press(screen.getByTestId("comic-reader-next-page"));

    await waitFor(() => {
      expect(screen.getAllByText("Page 2/2").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Loading page image...")).toBeNull();

    const updatedSwipeSurface = screen.getByTestId("comic-page-swipe-surface");
    const updatedComposedGesture = updatedSwipeSurface.props
      .gesture as typeof composedGesture;
    const previousPageGesture = updatedComposedGesture.__gestures.at(-1);
    comicAnimationMocks.withSpring.mockClear();
    comicAnimationMocks.withTiming.mockClear();
    comicWorkletMocks.scheduleOnRN.mockClear();

    act(() => {
      previousPageGesture?.__handlers.onStart?.();
      previousPageGesture?.__handlers.onUpdate({ translationX: 72 });
      previousPageGesture?.__handlers.onEnd({
        translationX: 72,
        translationY: 4,
        velocityX: 200,
      });
      previousPageGesture?.__handlers.onFinalize?.();
    });

    expect(comicAnimationMocks.withSpring).not.toHaveBeenCalled();
    expect(comicAnimationMocks.withTiming).toHaveBeenCalledTimes(1);
    const finishPreviousAnimation =
      comicAnimationMocks.withTiming.mock.calls[0]?.[2];
    act(() => {
      finishPreviousAnimation?.(true);
    });
    expect(comicWorkletMocks.scheduleOnRN).toHaveBeenCalledTimes(1);
    expect(comicWorkletMocks.scheduleOnRN.mock.calls[0]?.[1]).toBe(-1);
  });

  it(
    "opens an inline OCR text panel from ready overlay regions and routes selected words to dictionary lookup",
    async () => {
      const { default: ComicReaderScreen } =
        await import("./ComicReaderScreen");

      await renderReaderAndFlushEffects(
        <ComicReaderScreen itemId="book-one" />,
      );

      await waitFor(() => {
        expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
      });

      await act(async () => {
        fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
      });

      expect(screen.getByTestId("comic-ocr-text-panel")).toBeTruthy();
      expect(screen.getByText("Hello from OCR")).toBeTruthy();

      await act(async () => {
        fireEvent.press(screen.getByText("Hello"));
      });

      expect(comicReaderMocks.openLookup).toHaveBeenCalledWith({
        text: "Hello",
        sentence: "Hello from OCR",
        keyWord: "Hello",
        sceneKind: "comic",
        source: {
          sourceType: "comic",
          resourceId: "comic:book-one:0",
          sourceId: "comic:book-one:0:page:0:region:region-1",
          sourceTitle: "Book One",
        },
        location: { pageIndex: 0 },
        contextWindow: [{ text: "Hello from OCR" }],
        lookupOrigin: undefined,
      });
      expect(activityProbe.getContext().recent).toContainEqual(
        expect.objectContaining({
          type: "comic.lookup_opened.v1",
          domain: "comic",
          payload: expect.objectContaining({
            term: "Hello",
            pageIndex: 0,
          }),
        }),
      );
      expect(
        comicReaderMocks.DictionaryModal.mock.calls.some(([props]) => {
          return (
            props.visible === true &&
            props.lookupSourceMeta?.sourceType === "comic" &&
            props.lookupSourceMeta?.sourceId === "comic:book-one:0"
          );
        }),
      ).toBe(true);
    },
    COMIC_READER_OCR_FLOW_TIMEOUT_MS,
  );

  it("exposes cached OCR interactions before a held status request and withdraws them on no_text", async () => {
    let finish!: (response: unknown) => void;
    comicReaderMocks.getComicOcrStatus.mockImplementationOnce(
      (_source, _page, _revision, options) => {
        options.onCached(readyOcrResponse);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");
    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);
    await waitFor(() =>
      expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy(),
    );
    await act(async () => {
      fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
    });
    expect(screen.getByTestId("comic-ocr-text-panel")).toBeTruthy();
    await act(async () => {
      finish({
        ...readyOcrResponse,
        status: "no_text",
        result: { ...readyOcrResponse.result, status: "no_text", regions: [] },
      });
    });
    await waitFor(() =>
      expect(screen.queryByLabelText("OCR region Hello from OCR")).toBeNull(),
    );
    expect(screen.queryByTestId("comic-ocr-text-panel")).toBeNull();
  });

  it("closes the OCR text panel on outside press while keeping overlay regions active", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
    });

    expect(screen.getByTestId("comic-ocr-text-panel")).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId("comic-ocr-text-panel-backdrop"));
    });

    expect(screen.queryByTestId("comic-ocr-text-panel")).toBeNull();
    expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
  });

  it("keeps the OCR text panel open behind dictionary lookups", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
    });

    await act(async () => {
      fireEvent.press(screen.getByText("Hello"));
    });

    expect(comicReaderMocks.openLookup).toHaveBeenCalled();
    expect(screen.getByTestId("comic-ocr-text-panel")).toBeTruthy();
  });

  it("renders regular OCR words without underlines in the text panel", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
    });

    const tokenStyle = StyleSheet.flatten(
      screen.getByText("Hello").props.style,
    ) as Record<string, unknown> | undefined;
    expect(tokenStyle?.textDecorationLine).not.toBe("underline");
  });

  it("highlights unfamiliar OCR words without stacking a text underline", async () => {
    highlightStateMocks.studyWordSet = new Set(["hello"]);
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
    });

    await waitFor(() => {
      const tokenStyle = StyleSheet.flatten(
        screen.getByText("Hello").props.style,
      ) as Record<string, unknown> | undefined;
      expect(tokenStyle?.borderBottomColor).toBe(
        colorTokensByTheme.light.learning.wordHighlightBorder,
      );
      expect(tokenStyle?.borderBottomWidth).toBe(1.5);
      expect(tokenStyle?.textDecorationLine).not.toBe("underline");
    });
  });

  it("uses compact OCR text without provider line breaks for lookup context", async () => {
    comicReaderMocks.getComicOcrStatus.mockResolvedValueOnce(
      multilineOcrResponse,
    );
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(
        screen.getByLabelText(
          /OCR region SHIVER MY\s+MIZZEN MAST\s+BUT HE'S A RUM UN/,
        ),
      ).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(
        screen.getByLabelText(
          /OCR region SHIVER MY\s+MIZZEN MAST\s+BUT HE'S A RUM UN/,
        ),
      );
    });

    await act(async () => {
      fireEvent.press(screen.getByText("SHIVER"));
    });

    expect(comicReaderMocks.openLookup).toHaveBeenCalledWith({
      text: "SHIVER",
      sentence: "SHIVER MY MIZZEN MAST BUT HE'S A RUM UN",
      keyWord: "SHIVER",
      sceneKind: "comic",
      source: {
        sourceType: "comic",
        resourceId: "comic:book-one:0",
        sourceId: "comic:book-one:0:page:0:region:region-1",
        sourceTitle: "Book One",
      },
      location: { pageIndex: 0 },
      contextWindow: [{ text: "SHIVER MY MIZZEN MAST BUT HE'S A RUM UN" }],
      lookupOrigin: undefined,
    });
  });

  it("renders ready OCR overlay regions in scroll mode", async () => {
    mobileStorageAsync.getItem.mockResolvedValueOnce("scroll");
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
    });
  });

  it("uses backend page indexes when loading OCR status", async () => {
    comicReaderMocks.getComicBundle.mockResolvedValueOnce({
      ...comicBundle,
      blocks: Array.from({ length: 11 }, (_, index) => ({
        type: "image",
        page_index: index,
        image_path: `pages/${index}`,
        image_width: 1200,
        image_height: 1800,
        alt: `Page ${index + 1}`,
      })),
    });
    comicReaderMocks.getComicProgress.mockResolvedValueOnce({
      source_type: "comic",
      source_id: "comic:book-one:0",
      anchor: { kind: "page", index: 10 },
    });
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(comicReaderMocks.getComicOcrStatus).toHaveBeenCalledWith(
        "comic:book-one:0",
        10,
        COMIC_DOCUMENT_REVISION,
        expect.objectContaining({ onCached: expect.any(Function) }),
      );
    });
  });

  it("keeps PDF OCR hidden in the visual fallback reader", async () => {
    const { PdfReaderScreen } = await import("./ComicReaderScreen");
    await renderReaderAndFlushEffects(<PdfReaderScreen itemId="pdf-one" />);

    await act(async () => {
      fireEvent.press(screen.getByLabelText("Show PDF controls"));
    });

    expect(
      screen.queryByLabelText("Scan current PDF page with OCR"),
    ).toBeNull();
    expect(comicReaderMocks.getPdfOcrStatus).not.toHaveBeenCalled();
    expect(comicReaderMocks.scanPdfOcrPage).not.toHaveBeenCalled();
  });

  it("uses PDF labels on the PDF reader controls", async () => {
    const { PdfReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<PdfReaderScreen itemId="pdf-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("Show PDF controls")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Show PDF controls"));
    });
    expect(screen.getByLabelText("Jump to PDF page. Page 1/1")).toBeTruthy();
    expect(
      screen.queryByLabelText("Scan current PDF page with OCR"),
    ).toBeNull();
    expect(screen.queryByLabelText("Show comic controls")).toBeNull();
  });

  it.each(["ios", "android"] as const)(
    "keeps bottom navigation compact and expands reading options on %s",
    async (platform) => {
      Platform.OS = platform;
      const { default: ComicReaderScreen } =
        await import("./ComicReaderScreen");

      await renderReaderAndFlushEffects(
        <ComicReaderScreen itemId="book-one" />,
      );

      await waitFor(() => {
        expect(screen.getByLabelText("Show comic controls")).toBeTruthy();
      });
      await act(async () => {
        fireEvent.press(screen.getByLabelText("Show comic controls"));
      });

      const controlsSurface = StyleSheet.flatten(
        screen.getByTestId("comic-reader-bottom-controls").props.style,
      ) as Record<string, unknown>;
      const progressPill = StyleSheet.flatten(
        screen.getByLabelText("Jump to comic page. Page 1/1").props.style,
      ) as Record<string, unknown>;

      expect(controlsSurface.backgroundColor).toBeUndefined();
      expect(progressPill.backgroundColor).toBe(
        rgbaToken(colorTokensByTheme.light.surface.cardRgb, 0.94),
      );
      expect(screen.queryByText("Fit page")).toBeNull();
      expect(screen.queryByText("Fit width")).toBeNull();
      expect(
        screen.queryByLabelText("Scan current comic page with OCR"),
      ).toBeNull();
      expect(
        screen.getByLabelText("Open reading settings").props.accessibilityState
          .expanded,
      ).toBe(false);

      fireEvent.press(screen.getByLabelText("Open reading settings"));
      expect(
        screen.getByLabelText("Open reading settings").props.accessibilityState
          .expanded,
      ).toBe(true);
      const header = screen.getByTestId("comic-reader-header");
      const headerStyle = StyleSheet.flatten<ViewStyle>(header.props.style);
      const panelStyle = StyleSheet.flatten<ViewStyle>(
        screen.getByTestId("comic-reader-tools-panel").props.style,
      );
      expect(headerStyle.position).toBe("absolute");
      expect(headerStyle.backgroundColor).toBeUndefined();
      expect(header.props.pointerEvents).toBe("box-none");
      expect(panelStyle.backgroundColor).toBe(
        colorTokensByTheme.light.surface.card,
      );
      expect(screen.queryByTestId("comic-reader-mode")).not.toBeNull();
      expect(screen.queryByTestId("comic-reader-fit")).not.toBeNull();
      const getOption = (name: string) =>
        screen.getByRole(platform === "android" ? "radio" : "button", { name });
      expect(getOption("Paged").props.accessibilityState.selected).toBe(true);
      expect(getOption("Fit page").props.accessibilityState.selected).toBe(
        true,
      );

      fireEvent.press(getOption("Fit width"));
      expect(getOption("Fit width").props.accessibilityState.selected).toBe(
        true,
      );

      fireEvent.press(getOption("Scroll"));
      expect(getOption("Scroll").props.accessibilityState.selected).toBe(true);
      expect(screen.queryByText("Fit width")).toBeNull();
      expect(mobileStorageAsync.setItem).toHaveBeenLastCalledWith(
        "noquitlingo:comic-reader-mode:book-one",
        "scroll",
      );
      expect(
        screen.getByLabelText("Show or hide reading controls"),
      ).toBeTruthy();
      fireEvent.press(getOption("Paged"));
      expect(getOption("Fit width").props.accessibilityState.selected).toBe(
        true,
      );
      expect(mobileStorageAsync.setItem).toHaveBeenLastCalledWith(
        "noquitlingo:comic-reader-mode:book-one",
        "paged",
      );

      fireEvent.press(screen.getByLabelText("Open reading settings"));
      expect(screen.queryByTestId("comic-reader-tools-panel")).toBeNull();
      fireEvent.press(screen.getByLabelText("Open reading settings"));
      fireEvent.press(screen.getByTestId("comic-reader-tools-backdrop"));
      expect(screen.queryByTestId("comic-reader-tools-panel")).toBeNull();
      expect(
        screen.queryByTestId("comic-reader-bottom-controls"),
      ).not.toBeNull();
      fireEvent.press(screen.getByLabelText("Show comic controls"));
      expect(screen.queryByTestId("comic-reader-tools-toggle")).toBeNull();
      fireEvent.press(screen.getByLabelText("Show comic controls"));
      expect(screen.queryByTestId("comic-reader-tools-panel")).toBeNull();
      expect(comicReaderMocks.scanComicOcrPage).not.toHaveBeenCalled();
    },
  );

  it("keeps disabled page navigation pills visually consistent with enabled ones", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("Show comic controls")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Show comic controls"));
    });

    const previousPageButton = screen.getByTestId("comic-reader-previous-page");
    const previousPageStyle = StyleSheet.flatten(
      previousPageButton.props.style,
    ) as Record<string, unknown>;

    expect(previousPageButton.props.disabled).toBe(true);
    expect(previousPageStyle.opacity).toBeUndefined();
  });

  it("does not enlarge OCR overlay regions below the mapped text box", async () => {
    comicReaderMocks.getComicOcrStatus.mockResolvedValueOnce(
      smallHeightOcrResponse,
    );
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    let region: ReturnType<typeof screen.getByLabelText>;
    await waitFor(() => {
      region = screen.getByLabelText("OCR region Hello from OCR");
      expect(region).toBeTruthy();
    });

    const style = StyleSheet.flatten(region!.props.style) as Record<
      string,
      unknown
    >;
    expect(style.minHeight).toBeUndefined();
    expect(style.top).toBe(-1);
    expect(style.height).toBeLessThan(18);
  });

  it("places OCR overlay borders outside the mapped text box", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    let region: ReturnType<typeof screen.getByLabelText>;
    await waitFor(() => {
      region = screen.getByLabelText("OCR region Hello from OCR");
      expect(region).toBeTruthy();
    });

    const style = StyleSheet.flatten(region!.props.style) as Record<
      string,
      unknown
    >;
    expect(style.left).toBeLessThan(39);
    expect(style.top).toBeLessThan(188);
    expect(style.width).toBeGreaterThan(117);
    expect(style.height).toBeGreaterThan(29.25);
  });

  it("restores a saved directory before two held reads, retaining manual navigation when resume arrives", async () => {
    const { default: Reader } = await import("./ComicReaderScreen");
    comicReaderMocks.getComicBundle.mockResolvedValue(threePageComic());
    await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
    await waitFor(async () =>
      expect((await storage.usage(readerScope)).entries).toBe(1),
    );
    await cleanupAsync();
    queries.dispose();
    cache.dispose();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
    cache = new ClientReadCache(storage);
    cache.setScope(readerScope);
    await business.reopen(cache);
    business.runtime.setAvailable(true);
    queries = createClientReadQueryClient(cache);
    let releaseBundle!: (value: unknown) => void;
    let releaseProgress!: (value: unknown) => void;
    comicReaderMocks.getComicBundle.mockReturnValue(
      new Promise((resolve) => {
        releaseBundle = resolve;
      }),
    );
    comicReaderMocks.getComicProgress.mockReturnValue(
      new Promise((resolve) => {
        releaseProgress = resolve;
      }),
    );
    try {
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      expect(screen.getByTestId("visual-page-image")).toBeTruthy();
      expect(screen.queryByText(/Page progress is not saved/)).toBeNull();
      expect(screen.queryByTestId("visual-reader-retry")).toBeNull();
      fireEvent.press(screen.getByLabelText("Show comic controls"));
      fireEvent.press(screen.getByTestId("comic-reader-next-page"));
      expect(
        screen.getByLabelText("Jump to comic page. Page 2/3"),
      ).toBeTruthy();
      await settleSaveTimer();
      expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
      await act(async () =>
        releaseProgress({
          source_type: "comic",
          source_id: "comic:book-one:0",
          anchor: { kind: "page", index: 2 },
          is_completed: false,
        }),
      );
      await waitFor(
        () =>
          expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
            expect.objectContaining({
              source_id: "comic:book-one:0",
              document_revision: COMIC_DOCUMENT_REVISION,
              anchor: { kind: "page", index: 1 },
            }),
          ),
        { timeout: 2_000 },
      );
      expect(
        screen.getByLabelText("Jump to comic page. Page 2/3"),
      ).toBeTruthy();
      expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1);
      // Background manifest validation is still held, but reading now works normally.
      expect(screen.queryByTestId("visual-reader-cache-status")).toBeNull();
      expect(screen.queryByTestId("visual-reader-retry")).toBeNull();
    } finally {
      releaseBundle(threePageComic());
      releaseProgress({
        source_type: "comic",
        source_id: "comic:book-one:0",
        anchor: null,
      });
    }
  });

  it.each(["comic", "pdf"] as const)(
    "silently restores fresh %s content while keeping progress writable",
    async (kind) => {
      const { default: ComicReader, PdfReaderScreen } =
        await import("./ComicReaderScreen");
      const Reader = kind === "comic" ? ComicReader : PdfReaderScreen;
      const bundleMock =
        kind === "comic"
          ? comicReaderMocks.getComicBundle
          : comicReaderMocks.getPdfBundle;
      const progressMock =
        kind === "comic"
          ? comicReaderMocks.getComicProgress
          : comicReaderMocks.getPdfProgress;
      const itemId = kind === "comic" ? "book-one" : "pdf-one";
      bundleMock.mockResolvedValue({
        ...threePageComic(),
        source_type: kind,
        metadata: {
          document_revision:
            kind === "comic" ? COMIC_DOCUMENT_REVISION : PDF_DOCUMENT_REVISION,
        },
      });
      await renderReaderAndFlushEffects(<Reader itemId={itemId} />);
      await waitFor(async () =>
        expect((await storage.usage(readerScope)).entries).toBe(1),
      );
      await cleanupAsync();
      queries.dispose();
      cache.dispose();
      cache = new ClientReadCache(storage);
      cache.setScope(readerScope);
      await business.reopen(cache);
      business.runtime.setAvailable(true);
      queries = createClientReadQueryClient(cache);
      bundleMock.mockClear();
      progressMock.mockClear();
      await renderReaderAndFlushEffects(<Reader itemId={itemId} />);
      await waitFor(() => expect(progressMock).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(screen.queryByText(/Page progress is not saved/)).toBeNull(),
      );
      expect(screen.getByTestId("visual-page-image")).toBeTruthy();
      expect(bundleMock).not.toHaveBeenCalled();
      expect(screen.queryByTestId("visual-reader-cache-status")).toBeNull();
      expect(screen.queryByTestId("visual-reader-retry")).toBeNull();
      fireEvent.press(
        screen.getByLabelText(
          `Show ${kind === "comic" ? "comic" : "PDF"} controls`,
        ),
      );
      fireEvent.press(screen.getByTestId("comic-reader-next-page"));
      if (kind === "pdf") {
        expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
        fireEvent(screen.getByTestId("visual-page-image"), "load", {
          source: { width: 1200, height: 1800 },
        });
      }
      await waitFor(
        () =>
          expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
            expect.objectContaining({
              source_type: kind,
              anchor: { kind: "page", index: 1 },
            }),
          ),
        { timeout: 2_000 },
      );
    },
  );

  it.each(["comic", "pdf"] as const)(
    "keeps a retained %s quiet when refresh fails after resume succeeded",
    async (kind) => {
      const { default: ComicReader, PdfReaderScreen } =
        await import("./ComicReaderScreen");
      const Reader = kind === "comic" ? ComicReader : PdfReaderScreen;
      const bundleMock =
        kind === "comic"
          ? comicReaderMocks.getComicBundle
          : comicReaderMocks.getPdfBundle;
      const itemId = kind === "comic" ? "book-one" : "pdf-one";
      await renderReaderAndFlushEffects(<Reader itemId={itemId} />);
      await waitFor(async () =>
        expect((await storage.usage(readerScope)).entries).toBe(1),
      );
      await cleanupAsync();
      queries.dispose();
      cache.dispose();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_001);
      cache = new ClientReadCache(storage);
      cache.setScope(readerScope);
      await business.reopen(cache);
      business.runtime.setAvailable(true);
      queries = createClientReadQueryClient(cache);
      bundleMock.mockRejectedValueOnce(new Error("private refresh detail"));
      await renderReaderAndFlushEffects(<Reader itemId={itemId} />);
      await waitFor(() => expect(queries.client.isFetching()).toBe(0));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByTestId("visual-reader-cache-status")).toBeNull();
      expect(screen.queryByTestId("visual-reader-retry")).toBeNull();
      expect(screen.getByTestId("visual-page-image")).toBeTruthy();
      expect(screen.queryByText("private refresh detail")).toBeNull();
    },
  );

  it.each(["comic", "pdf"] as const)(
    "saves %s locally during remote failure and restores it after restart",
    async (kind) => {
      const { default: ComicReader, PdfReaderScreen } =
        await import("./ComicReaderScreen");
      const original = comicReaderMocks.authFetch.getMockImplementation()!;
      let unavailable = true;
      comicReaderMocks.authFetch.mockImplementation(async (path, init) =>
        unavailable && String(path).startsWith("/api/content/progress")
          ? new Response(null, { status: 503 })
          : original(path, init),
      );
      const fixture = {
        ...threePageComic(),
        source_type: kind,
        metadata: {
          document_revision:
            kind === "pdf" ? PDF_DOCUMENT_REVISION : COMIC_DOCUMENT_REVISION,
        },
      };
      (kind === "comic"
        ? comicReaderMocks.getComicBundle
        : comicReaderMocks.getPdfBundle
      ).mockResolvedValue(fixture);
      await renderReaderAndFlushEffects(
        kind === "comic" ? (
          <ComicReader itemId="book-one" />
        ) : (
          <PdfReaderScreen itemId="pdf-one" />
        ),
      );
      expect(screen.queryByText(/Page progress is not saved/)).toBeNull();
      fireEvent.press(
        screen.getByLabelText(
          `Show ${kind === "comic" ? "comic" : "PDF"} controls`,
        ),
      );
      fireEvent.press(screen.getByTestId("comic-reader-next-page"));
      if (kind === "pdf") {
        await settleSaveTimer();
        expect(
          [...bookmarks.values()].map((raw) => JSON.parse(raw).pageIndex),
        ).not.toContain(1);
        fireEvent(screen.getByTestId("visual-page-image"), "load", {
          source: { width: 1200, height: 1800 },
        });
      }
      await settleSaveTimer();
      expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
      expect([...bookmarks.values()].map((raw) => JSON.parse(raw))).toEqual([
        expect.objectContaining({
          sourceType: kind,
          pageIndex: 1,
          pending: true,
        }),
      ]);
      await cleanupAsync();
      await renderReaderAndFlushEffects(
        kind === "comic" ? (
          <ComicReader itemId="book-one" />
        ) : (
          <PdfReaderScreen itemId="pdf-one" />
        ),
      );
      expect(
        new URL(
          screen.getByTestId("visual-page-image").props.source.uri,
          "https://test",
        ).searchParams.get("path"),
      ).toBe("pages/1");
      unavailable = false;
      // A previously unseen remote position is never overwritten on reconnect.
      await cleanupAsync();
      await renderReaderAndFlushEffects(
        kind === "comic" ? (
          <ComicReader itemId="book-one" />
        ) : (
          <PdfReaderScreen itemId="pdf-one" />
        ),
      );
      await waitFor(() =>
        expect(
          screen.getByText("Where would you like to continue?"),
        ).toBeTruthy(),
      );
      fireEvent.press(screen.getByText("Page 2 on this device"));
      await waitFor(() =>
        expect(contentProgressApi.putProgress).toHaveBeenCalledWith(
          expect.objectContaining({
            source_type: kind,
            anchor: { kind: "page", index: 1 },
          }),
        ),
      );
    },
  );

  it("withdraws denied content without retry loops or late OCR publication", async () => {
    const { default: Reader } = await import("./ComicReaderScreen");
    let releaseOcr!: (value: unknown) => void;
    comicReaderMocks.getComicOcrStatus.mockReturnValue(
      new Promise((resolve) => {
        releaseOcr = resolve;
      }),
    );
    const original = comicReaderMocks.authFetch.getMockImplementation()!;
    comicReaderMocks.authFetch.mockImplementation(async (path, init) =>
      String(path).startsWith("/api/content/progress")
        ? new Response("private denied detail", { status: 403 })
        : original(path, init),
    );
    try {
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      await waitFor(() =>
        expect(screen.queryByTestId("visual-page-image")).toBeNull(),
      );
      const reads = comicReaderMocks.authFetch.mock.calls.length;
      await act(async () => releaseOcr(readyOcrResponse));
      await settleSaveTimer();
      expect(comicReaderMocks.authFetch).toHaveBeenCalledTimes(reads);
      expect(screen.queryByLabelText("OCR region Hello from OCR")).toBeNull();
      expect(screen.queryByText("private denied detail")).toBeNull();
      expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
    } finally {
      releaseOcr?.(readyOcrResponse);
    }
  });

  it.each([403, 409])(
    "inspects image-only %s without saving through a denied or changed document",
    async (status) => {
      const { default: Reader } = await import("./ComicReaderScreen");
      comicReaderMocks.getComicBundle.mockResolvedValue(threePageComic());
      const original = comicReaderMocks.authFetch.getMockImplementation()!;
      comicReaderMocks.authFetch.mockImplementation(async (path, init) =>
        String(path).includes("/api/content/asset")
          ? new Response("private asset failure", { status })
          : original(path, init),
      );
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      await waitFor(() =>
        expect(screen.queryByText(/Page progress is not saved/)).toBeNull(),
      );
      fireEvent.press(screen.getByLabelText("Show comic controls"));
      await act(async () => {
        screen.getByTestId("visual-page-image").props.onError();
      });
      if (status === 403) {
        await waitFor(() =>
          expect(screen.queryByTestId("visual-page-image")).toBeNull(),
        );
        expect(
          screen.queryByLabelText("Jump to comic page. Page 1/3"),
        ).toBeNull();
      } else {
        await waitFor(() =>
          expect(
            screen.getByText(
              "This comic changed. Reload it before saving progress.",
            ),
          ).toBeTruthy(),
        );
        fireEvent.press(screen.getByTestId("comic-reader-next-page"));
        await settleSaveTimer();
        expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
        const revisionB = `sha256:${"d".repeat(64)}`;
        comicReaderMocks.getComicBundle.mockResolvedValue({
          ...threePageComic(),
          metadata: { document_revision: revisionB },
        });
        comicReaderMocks.authFetch.mockImplementation(original);
        fireEvent.press(screen.getByTestId("visual-reader-retry"));
        await waitFor(() =>
          expect(
            screen.getByTestId("visual-page-image").props.source.uri,
          ).toContain(encodeURIComponent(revisionB)),
        );
        await waitFor(() =>
          expect(screen.queryByText(/Reload it before saving/)).toBeNull(),
        );
      }
      expect(screen.queryByText("private asset failure")).toBeNull();
      expect(contentProgressApi.putProgress).not.toHaveBeenCalled();
    },
  );

  it.each(["source", "page", "revision"])(
    "rejects completed OCR for the wrong %s without a background retry loop",
    async (field) => {
      const { default: Reader } = await import("./ComicReaderScreen");
      const wrong = {
        ...readyOcrResponse.result,
        ...(field === "source" ? { source_id: "comic:other:0" } : {}),
        ...(field === "page"
          ? { target: { kind: "page", id: "1", index: 1 } }
          : {}),
        ...(field === "revision"
          ? { document_revision: PDF_DOCUMENT_REVISION }
          : {}),
      };
      comicReaderMocks.getComicOcrStatus.mockResolvedValue({
        ...readyOcrResponse,
        result: wrong,
      });
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      await waitFor(() =>
        expect(comicReaderMocks.getComicOcrStatus).toHaveBeenCalledTimes(1),
      );
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
      expect(screen.queryByLabelText("OCR region Hello from OCR")).toBeNull();
      expect(comicReaderMocks.getComicOcrStatus).toHaveBeenCalledTimes(1);
      expect(comicReaderMocks.scanComicOcrPage).not.toHaveBeenCalled();
    },
  );

  it.each([
    [403, "usage.email_verification_required"],
    [409, "usage.operation_conflict"],
  ])(
    "keeps the document readable after an OCR status read rejects HTTP %s",
    async (status, code) => {
      const { default: Reader } = await import("./ComicReaderScreen");
      comicReaderMocks.getComicOcrStatus.mockRejectedValueOnce(
        new ApiError(status as number, "private service detail", undefined, {
          code: code as string,
          params: {},
          retryable: false,
        }),
      );
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      await waitFor(() =>
        expect(comicReaderMocks.getComicOcrStatus).toHaveBeenCalledTimes(1),
      );
      expect(screen.getByTestId("visual-page-image")).toBeTruthy();
      expect(comicReaderMocks.replace).not.toHaveBeenCalled();
      expect(screen.queryByText("private service detail")).toBeNull();
      expect(comicReaderMocks.scanComicOcrPage).not.toHaveBeenCalled();
    },
  );

  it("does not publish an old account's write or OCR after switching away and back", async () => {
    const { default: Reader } = await import("./ComicReaderScreen");
    const { notifyContentProgressChanged } =
      await import("@noquitlingo/shared");
    vi.mocked(notifyContentProgressChanged).mockClear();
    comicReaderMocks.getComicBundle.mockResolvedValue(threePageComic());
    let releaseWrite!: (value: any) => void;
    let releaseOcr!: (value: unknown) => void;
    vi.mocked(contentProgressApi.putProgress).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseWrite = resolve;
      }),
    );
    comicReaderMocks.getComicOcrStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseOcr = resolve;
      }),
    );
    try {
      await renderReaderAndFlushEffects(<Reader itemId="book-one" />);
      await waitFor(() =>
        expect(screen.queryByText(/Page progress is not saved/)).toBeNull(),
      );
      fireEvent.press(screen.getByLabelText("Show comic controls"));
      fireEvent.press(screen.getByTestId("comic-reader-next-page"));
      await waitFor(
        () => expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(1),
        { timeout: 2_000 },
      );
      await act(async () => {
        cache.setScope(otherScope);
        cache.setScope(readerScope);
      });
      await waitFor(() =>
        expect(
          new URL(
            screen.getByTestId("visual-page-image").props.source.uri,
            "https://test",
          ).searchParams.get("path"),
        ).toBe("pages/1"),
      );
      await act(async () => {
        releaseWrite({
          source_type: "comic",
          source_id: "comic:book-one:0",
          document_revision: COMIC_DOCUMENT_REVISION,
          anchor: { kind: "page", index: 1 },
          is_completed: true,
        });
        releaseOcr({
          ...readyOcrResponse,
          result: {
            ...readyOcrResponse.result,
            regions: [
              {
                ...readyOcrResponse.result.regions[0],
                text: "Retired account OCR",
              },
            ],
          },
        });
      });
      await settleSaveTimer();
      expect(notifyContentProgressChanged).not.toHaveBeenCalled();
      expect(
        screen.queryByLabelText("OCR region Retired account OCR"),
      ).toBeNull();
      // The new admission may replay the same durable write; the retired
      // callback must neither publish nor delete its replacement's bookmark.
      expect(contentProgressApi.putProgress).toHaveBeenCalledTimes(2);
      expect([...bookmarks.values()].map((raw) => JSON.parse(raw))).toEqual([
        expect.objectContaining({ scope: readerScope, pageIndex: 1 }),
      ]);
    } finally {
      releaseWrite?.({});
      releaseOcr?.(readyOcrResponse);
    }
  });
});
