import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../ui";
import ReadingMode from "./ReadingMode";

function createDeferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

const readingApiMocks = vi.hoisted(() => ({
  getEpubCatalog: vi.fn(),
  getEpubUnitsWithStatus: vi.fn(),
  getReadingBundle: vi.fn(),
}));

vi.mock("../../api/reading", () => readingApiMocks);

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        activeWordbookWords: [],
        autoAddLookupToReview: false,
        autoPronounce: false,
        collocationDisplayLevel: "core",
        markerModePrefetchExplanation: false,
      },
    },
  }),
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ currentEpisode: null }),
}));

vi.mock("@lumoralingo/shared", () => ({
  useCollocationLoader: () => ({
    getCollocations: vi.fn(() => []),
    loadCollocations: vi.fn(),
    prefetchCollocations: vi.fn(),
  }),
  useWordExplainer: () => ({
    selectedWord: null,
    isPhrase: false,
    inspectorData: null,
    isInspecting: false,
    contextExplanation: null,
    isExplaining: false,
    explainStyle: "default",
    currentSentenceContext: "",
    handleWordClick: vi.fn(),
    closeInspector: vi.fn(),
    changeExplainStyle: vi.fn(),
    generatedImage: null,
    isGeneratingImage: false,
    imagePrompt: null,
    generateImage: vi.fn(),
    prefetchContextExplanation: vi.fn(),
  }),
}));

describe("ReadingMode behavior", () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
    window.scrollTo = vi.fn();
    readingApiMocks.getEpubCatalog.mockReset();
    readingApiMocks.getEpubUnitsWithStatus.mockReset();
    readingApiMocks.getReadingBundle.mockReset();
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
  });

  it("shows a loading state instead of the empty state while the requested book catalog is pending", async () => {
    const catalog = createDeferred<{
      items: Array<{ id: string; title: string; size_bytes: number }>;
    }>();
    readingApiMocks.getEpubCatalog.mockReturnValue(catalog.promise);

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    expect(await screen.findByText(/loading library/i)).toBeVisible();
    expect(screen.queryByText(/no articles available/i)).not.toBeInTheDocument();

    catalog.resolve({
      items: [{ id: "book-one", title: "Book One", size_bytes: 1024 }],
    });

    await waitFor(() => {
      expect(readingApiMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith(
        "book-one",
      );
    });
  });
});
