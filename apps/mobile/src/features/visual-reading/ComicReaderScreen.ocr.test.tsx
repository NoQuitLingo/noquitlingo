import React from "react";
import { StyleSheet } from "react-native";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../test/renderWithProviders";
import { colorTokens, rgbaToken } from "../../styles/tokens";

const COMIC_READER_OCR_FLOW_TIMEOUT_MS = 10_000;
const activityProbe = createCurrentActivityTestProbe();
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
  accessToken: "image-token",
  refreshAccessToken: vi.fn(),
  openLookup: vi.fn(),
  closeInspector: vi.fn(),
  changeExplainStyle: vi.fn(),
  generateImage: vi.fn(),
  DictionaryModal: vi.fn((_props: any) => null),
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useFocusEffect: vi.fn(),
  useRouter: () => ({
    back: comicReaderMocks.back,
    replace: comicReaderMocks.replace,
  }),
}));

vi.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync,
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ChevronLeft: Icon,
    ChevronRight: Icon,
    RotateCcw: Icon,
    ScanText: Icon,
    X: Icon,
  };
});

vi.mock("@lumoralingo/api", () => ({
  apiGet: comicReaderMocks.apiGet,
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

vi.mock("@lumoralingo/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/shared")>()),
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
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    contextualLookupSession: null,
    conversation: undefined,
    openLookup: comicReaderMocks.openLookup,
    closeInspector: comicReaderMocks.closeInspector,
    changeExplainStyle: comicReaderMocks.changeExplainStyle,
    generateImage: comicReaderMocks.generateImage,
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

const readyOcrResponse = {
  status: "ready" as const,
  source_id: "comic:book-one:0",
  target: { kind: "page" as const, id: "0", index: 0 },
  result: {
    source_type: "comic",
    source_id: "comic:book-one:0",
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
  const renderReaderAndFlushEffects = async (element: React.ReactElement) => {
    const rendered = renderWithProviders(element);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    return rendered;
  };

  beforeEach(() => {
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
    comicReaderMocks.accessToken = "image-token";
    mobileStorageAsync.getItem.mockReset();
    mobileStorageAsync.setItem.mockReset();
    mobileStorageAsync.getItem.mockResolvedValue(null);
    mobileStorageAsync.setItem.mockResolvedValue(undefined);
    comicAnimationMocks.withSpring.mockClear();
    comicAnimationMocks.withTiming.mockClear();
    comicWorkletMocks.scheduleOnRN.mockClear();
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

  it(
    "routes visual PDF OCR selections through a bounded PDF lookup session",
    async () => {
      const { PdfReaderScreen } = await import("./ComicReaderScreen");

      await renderReaderAndFlushEffects(<PdfReaderScreen itemId="pdf-one" />);

      await waitFor(() => {
        expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy();
      });
      expect(comicReaderMocks.getPdfProgress).toHaveBeenCalledWith(
        "pdf:pdf-one:0",
        PDF_DOCUMENT_REVISION,
      );
      expect(comicReaderMocks.getPdfOcrStatus).toHaveBeenCalledWith(
        "pdf:pdf-one:0",
        0,
        PDF_DOCUMENT_REVISION,
      );

      await act(async () => {
        fireEvent.press(screen.getByLabelText("OCR region Hello from OCR"));
      });
      await act(async () => {
        fireEvent.press(screen.getByText("Hello"));
      });

      expect(comicReaderMocks.openLookup).toHaveBeenCalledWith({
        text: "Hello",
        sentence: "Hello from OCR",
        keyWord: "Hello",
        sceneKind: "pdf",
        source: {
          sourceType: "pdf",
          resourceId: "pdf:pdf-one:0",
          sourceId: "pdf:pdf-one:0:page:0:region:region-1",
          sourceTitle: "PDF One",
        },
        location: { pageIndex: 0 },
        contextWindow: [{ text: "Hello from OCR" }],
        lookupOrigin: undefined,
      });
    },
    COMIC_READER_OCR_FLOW_TIMEOUT_MS,
  );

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
        colorTokens.learning.wordHighlightBorder,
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
      blocks: [
        {
          type: "image",
          page_index: 10,
          image_path: "pages/10",
          image_width: 1200,
          image_height: 1800,
          alt: "Page 11",
        },
      ],
    });
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

    await waitFor(() => {
      expect(comicReaderMocks.getComicOcrStatus).toHaveBeenCalledWith(
        "comic:book-one:0",
        10,
      );
    });
  });

  it(
    "polls queued current-page PDF OCR to a terminal revision-bound result",
    async () => {
      const missingResponse = {
        status: "missing" as const,
        source_id: "pdf:pdf-one:0",
        target: { kind: "page" as const, id: "0", index: 0 },
      };
      const readyResponse = {
        ...readyOcrResponse,
        source_id: "pdf:pdf-one:0",
        target: { kind: "page" as const, id: "0", index: 0 },
        result: {
          ...readyOcrResponse.result,
          source_type: "pdf",
          source_id: "pdf:pdf-one:0",
          document_revision: PDF_DOCUMENT_REVISION,
        },
      };
      comicReaderMocks.getPdfOcrStatus
        .mockResolvedValueOnce(missingResponse)
        .mockResolvedValueOnce(readyResponse);
      comicReaderMocks.scanPdfOcrPage.mockResolvedValueOnce({
        status: "queued",
        source_id: "pdf:pdf-one:0",
        target: { kind: "page" as const, id: "0", index: 0 },
      });
      const { PdfReaderScreen } = await import("./ComicReaderScreen");
      await renderReaderAndFlushEffects(<PdfReaderScreen itemId="pdf-one" />);

      await act(async () => {
        fireEvent.press(screen.getByLabelText("Show PDF controls"));
      });
      await act(async () => {
        fireEvent.press(
          screen.getByLabelText("Scan current PDF page with OCR"),
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1600));
      });

      await waitFor(() =>
        expect(screen.getByLabelText("OCR region Hello from OCR")).toBeTruthy(),
      );
      expect(comicReaderMocks.getPdfOcrStatus).toHaveBeenLastCalledWith(
        "pdf:pdf-one:0",
        0,
        PDF_DOCUMENT_REVISION,
      );
    },
    COMIC_READER_OCR_FLOW_TIMEOUT_MS,
  );

  it("uses PDF labels on the PDF reader controls", async () => {
    const { PdfReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<PdfReaderScreen itemId="pdf-one" />);

    await waitFor(() => {
      expect(screen.getByLabelText("Show PDF controls")).toBeTruthy();
    });
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Show PDF controls"));
    });
    expect(
      screen.getByLabelText("Scan current PDF page with OCR"),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Show comic controls")).toBeNull();
  });

  it("uses readable cover badge styling on bottom control pills without adding a full-width bar", async () => {
    const { default: ComicReaderScreen } = await import("./ComicReaderScreen");

    await renderReaderAndFlushEffects(<ComicReaderScreen itemId="book-one" />);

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
      rgbaToken(colorTokens.surface.cardRgb, 0.94),
    );
  });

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
});
