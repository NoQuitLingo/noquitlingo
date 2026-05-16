import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  markReadingUnitCompleted: vi.fn(),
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
    readingApiMocks.markReadingUnitCompleted.mockReset();
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
    readingApiMocks.markReadingUnitCompleted.mockResolvedValue({
      source_type: "epub",
      source_id: "epub:book-one:0",
      anchor: { kind: "sentence", index: 11 },
      is_completed: false,
    });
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

  it("marks a chapter as read from the card action without opening it", async () => {
    const user = userEvent.setup();
    readingApiMocks.getEpubCatalog.mockResolvedValue({
      items: [{ id: "book-one", title: "Book One", size_bytes: 1024 }],
    });
    readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({
      units: [
        {
          source_id: "epub:book-one:0",
          title: "Chapter One",
          sentence_count: 12,
          progress_total: 12,
          progress_unit: "sentence",
          status: "not_started",
        },
      ],
    });

    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/reading?book_id=book-one"]}>
          <ReadingMode />
        </MemoryRouter>
      </ToastProvider>,
    );

    await screen.findByText("Chapter One");

    await user.click(screen.getByRole("button", { name: /mark chapter one as read/i }));

    expect(readingApiMocks.markReadingUnitCompleted).toHaveBeenCalledWith({
      sourceId: "epub:book-one:0",
      anchorKind: "sentence",
      total: 12,
    });
    expect(readingApiMocks.getReadingBundle).not.toHaveBeenCalled();
    expect(await screen.findByText("COMPLETED")).toBeVisible();
  });
});
