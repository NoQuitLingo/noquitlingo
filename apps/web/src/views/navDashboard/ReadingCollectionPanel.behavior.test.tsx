import type { ComponentProps } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SourceShelfItem } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReadingCollectionPanel } from "./ReadingCollectionPanel";

const apiMocks = vi.hoisted(() => ({
  getLocalSourceLibrary: vi.fn(),
}));
const navMocks = vi.hoisted(() => ({
  getEpubUnitsWithStatus: vi.fn(),
}));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    sourcesApi: {
      ...actual.sourcesApi,
      getLocalSourceLibrary: apiMocks.getLocalSourceLibrary,
    },
  };
});

vi.mock("../../api/navDashboard", () => ({
  getEpubUnitsWithStatus: navMocks.getEpubUnitsWithStatus,
}));

const makeItem = (
  itemId: string,
  overrides: Partial<SourceShelfItem> = {},
): SourceShelfItem => ({
  item_db_id: Number(itemId.replace(/\D/g, "")) || itemId.length,
  item_id: itemId,
  title: `Book ${itemId}`,
  item_type: "book",
  mode_capabilities: {
    reading: "native",
    sentence_study: "derivable",
  },
  index_status: "indexed",
  source_format: "epub",
  ...overrides,
});

const makeLibraryResponse = ({
  hasMore,
  items,
  offset,
}: {
  hasMore: boolean;
  items: SourceShelfItem[];
  offset: number;
}) => ({
  schema_version: "1.0",
  sources: [
    {
      source_db_id: 1,
      source_id: "builtin:reading:local",
      source_type: "reading" as const,
      title: "Local Reading Library",
      items,
      item_count: hasMore ? offset + items.length + 1 : offset + items.length,
      items_limit: 36,
      items_offset: offset,
      has_more_items: hasMore,
    },
  ],
});

const renderPanel = ({
  onOpenSource = vi.fn(),
  sourceId = null,
}: {
  onOpenSource?: ComponentProps<typeof ReadingCollectionPanel>["onOpenSource"];
  sourceId?: string | null;
} = {}) =>
  render(
    <ReadingCollectionPanel
      collectionDescription="Local EPUB and PDF books"
      collectionTitle="Reading Sources"
      onBack={vi.fn()}
      onNavigateMode={vi.fn()}
      onOpenSource={onOpenSource}
      sourceId={sourceId}
    />,
  );

describe("ReadingCollectionPanel pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
  });

  it("loads only the first bounded shelf page", async () => {
    apiMocks.getLocalSourceLibrary.mockResolvedValue(
      makeLibraryResponse({
        hasMore: true,
        items: [makeItem("1"), makeItem("2")],
        offset: 0,
      }),
    );

    renderPanel();

    expect(
      await screen.findByRole("button", { name: /Book 1/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Book 2/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Load more sources" }),
    ).toBeInTheDocument();
    expect(apiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);
    expect(apiMocks.getLocalSourceLibrary).toHaveBeenCalledWith(
      {
        sourceId: "builtin:reading:local",
        itemsLimit: 36,
        itemsOffset: 0,
        includeCollections: false,
      },
      expect.any(AbortSignal),
    );
  });

  it("merges later pages without duplicates and stops on the final page", async () => {
    const user = userEvent.setup();
    apiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce(
        makeLibraryResponse({
          hasMore: true,
          items: [makeItem("1"), makeItem("2")],
          offset: 0,
        }),
      )
      .mockResolvedValueOnce(
        makeLibraryResponse({
          hasMore: false,
          items: [makeItem("2"), makeItem("3")],
          offset: 2,
        }),
      );

    renderPanel();

    await user.click(
      await screen.findByRole("button", { name: "Load more sources" }),
    );

    expect(
      await screen.findByRole("button", { name: /Book 3/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Book 2/i })).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Load more sources" }),
    ).not.toBeInTheDocument();
    expect(apiMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(
      2,
      {
        sourceId: "builtin:reading:local",
        itemsLimit: 36,
        itemsOffset: 2,
        includeCollections: false,
      },
      expect.any(AbortSignal),
    );
  });

  it("shows a recoverable next-page error", async () => {
    const user = userEvent.setup();
    apiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce(
        makeLibraryResponse({
          hasMore: true,
          items: [makeItem("1")],
          offset: 0,
        }),
      )
      .mockRejectedValueOnce(new Error("Page request failed"))
      .mockResolvedValueOnce(
        makeLibraryResponse({
          hasMore: false,
          items: [makeItem("2")],
          offset: 1,
        }),
      );

    renderPanel();

    await user.click(
      await screen.findByRole("button", { name: "Load more sources" }),
    );
    expect(
      await screen.findByText(
        "We couldn't load more reading sources. Try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Page request failed")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Retry loading sources" }),
    );
    expect(
      await screen.findByRole("button", { name: /Book 2/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("We couldn't load more reading sources. Try again."),
    ).not.toBeInTheDocument();
    expect(apiMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ itemsOffset: 1 }),
      expect.any(AbortSignal),
    );
  });

  it("keeps PDF cards in Reading Sources and opens their source detail", async () => {
    const user = userEvent.setup();
    const onOpenSource = vi.fn();
    apiMocks.getLocalSourceLibrary.mockResolvedValue(
      makeLibraryResponse({
        hasMore: false,
        items: [
          makeItem("pdf-book", {
            item_db_id: 42,
            source_format: "pdf",
            title: "PDF Book",
          }),
        ],
        offset: 0,
      }),
    );

    renderPanel({ onOpenSource });

    await user.click(
      await screen.findByRole("button", { name: /PDF Book PDF document/i }),
    );
    expect(onOpenSource).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "pdf:pdf-book:0",
        sourceType: "pdf",
        collectionId: "reading",
      }),
    );
  });

  it("resolves a direct source link without walking preceding pages", async () => {
    const targetItem = makeItem("target", {
      item_db_id: 99,
      title: "Target Book",
    });
    apiMocks.getLocalSourceLibrary.mockImplementation(
      (options: { itemId?: string; itemsOffset?: number }) => {
        if (options.itemId === "target") {
          return Promise.resolve(
            makeLibraryResponse({
              hasMore: false,
              items: [targetItem],
              offset: 0,
            }),
          );
        }
        return Promise.resolve(
          makeLibraryResponse({
            hasMore: true,
            items: [makeItem("first")],
            offset: options.itemsOffset ?? 0,
          }),
        );
      },
    );

    renderPanel({ sourceId: "epub:target" });

    const detail = await screen.findByTestId("source-detail-hero");
    expect(
      within(detail).getByRole("heading", { name: "Target Book" }),
    ).toBeInTheDocument();
    expect(apiMocks.getLocalSourceLibrary).toHaveBeenCalledWith(
      {
        sourceId: "builtin:reading:local",
        itemId: "target",
        itemsLimit: 1,
        itemsOffset: 0,
        includeCollections: false,
      },
      expect.any(AbortSignal),
    );
    await waitFor(() => {
      expect(navMocks.getEpubUnitsWithStatus).toHaveBeenCalledWith("target");
    });
    expect(
      apiMocks.getLocalSourceLibrary.mock.calls.some(
        ([options]) => options.itemsOffset > 0,
      ),
    ).toBe(false);
  });
});
