import { beforeEach, describe, expect, it, vi } from "vitest";

const { readingApiMock, desktopBridgeMock, contentProgressAdapterMock } =
  vi.hoisted(() => ({
    readingApiMock: {
      getEpubCatalog: vi.fn(),
      getEpubUnitsWithStatus: vi.fn(),
      getPlainTextCatalog: vi.fn(),
      getPlainTextUnitsWithStatus: vi.fn(),
      getReadingBundle: vi.fn(),
      importPlainTextContent: vi.fn(),
    },
    desktopBridgeMock: {
      pickFileFromDesktopDialog: vi.fn(),
    },
    contentProgressAdapterMock: {
      putProgress: vi.fn(),
    },
  }));

vi.mock("../api/reading", () => readingApiMock);
vi.mock("./desktopBridge", () => desktopBridgeMock);
vi.mock("./contentProgressAdapter", () => ({
  contentProgressAdapter: contentProgressAdapterMock,
}));

import {
  getReadingBundle,
  getReadingCatalog,
  getReadingUnitsWithStatus,
  markReadingUnitCompleted,
  pickAndImportDesktopLocalTextContent,
} from "./readingContentAdapter";

describe("readingContentAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses remote reading APIs outside desktop Local-Only mode", async () => {
    readingApiMock.getEpubCatalog.mockResolvedValueOnce({ items: [] });
    readingApiMock.getPlainTextCatalog.mockResolvedValueOnce({ items: [] });
    readingApiMock.getEpubUnitsWithStatus.mockResolvedValueOnce({ units: [] });
    readingApiMock.getReadingBundle.mockResolvedValueOnce({
      id: "epub:book:0",
    });

    await getReadingCatalog();
    await getReadingUnitsWithStatus("book", { limit: 10, offset: 0 });
    await getReadingBundle("epub:book:0", { includeSentences: false });

    expect(readingApiMock.getEpubCatalog).toHaveBeenCalled();
    expect(readingApiMock.getPlainTextCatalog).toHaveBeenCalled();
    expect(readingApiMock.getEpubUnitsWithStatus).toHaveBeenCalledWith("book", {
      limit: 10,
      offset: 0,
    });
    expect(readingApiMock.getReadingBundle).toHaveBeenCalledWith(
      "epub:book:0",
      { includeSentences: false },
    );
  });

  it("keeps reading content reads on shared APIs in Local-Only mode", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    readingApiMock.getEpubCatalog.mockResolvedValueOnce({
      items: [],
    });
    readingApiMock.getPlainTextCatalog.mockResolvedValueOnce({
      items: [{ id: "plain-text-item-1", source_type: "plain_text" }],
    });
    readingApiMock.getPlainTextUnitsWithStatus.mockResolvedValueOnce({
      units: [{ source_id: "plain_text:item-1:0" }],
      total_units: 1,
    });
    readingApiMock.getReadingBundle.mockResolvedValueOnce({
      id: "plain_text:item-1:0",
      source_type: "plain_text",
      title: "Local",
      blocks: [],
    });

    await expect(getReadingCatalog(settings)).resolves.toMatchObject({
      items: [{ id: "plain-text-item-1", source_type: "plain_text" }],
    });
    await expect(
      getReadingUnitsWithStatus(
        "plain-text-item-1",
        { limit: 80, offset: 0 },
        settings,
      ),
    ).resolves.toMatchObject({ total_units: 1 });
    await expect(
      getReadingBundle("plain_text:item-1:0", {}, settings),
    ).resolves.toMatchObject({ source_type: "plain_text" });

    expect(readingApiMock.getPlainTextCatalog).toHaveBeenCalled();
    expect(readingApiMock.getPlainTextUnitsWithStatus).toHaveBeenCalledWith(
      "plain-text-item-1",
      { limit: 80, offset: 0 },
    );
    expect(readingApiMock.getReadingBundle).toHaveBeenCalledWith(
      "plain_text:item-1:0",
      {},
    );
  });

  it("marks local plain text progress with the source type provided by the caller", async () => {
    contentProgressAdapterMock.putProgress.mockResolvedValueOnce({
      source_type: "plain_text",
      source_id: "plain_text:item-1:0",
      anchor: { kind: "sentence", index: 4 },
      updated_at: "2026-07-02T00:00:00.000Z",
    });

    await markReadingUnitCompleted({
      sourceId: "plain_text:item-1:0",
      sourceType: "plain_text",
      anchorKind: "sentence",
      total: 5,
      settings: { desktopRuntimeMode: "local-only" },
    });

    expect(contentProgressAdapterMock.putProgress).toHaveBeenCalledWith(
      {
        source_type: "plain_text",
        source_id: "plain_text:item-1:0",
        anchor: { kind: "sentence", index: 4 },
      },
      { desktopRuntimeMode: "local-only" },
    );
  });

  it("imports picked desktop text through the shared Python content API", async () => {
    const file = {
      name: "notes.txt",
      type: "text/plain",
      text: vi.fn().mockResolvedValue("One. Two."),
    };
    desktopBridgeMock.pickFileFromDesktopDialog.mockResolvedValueOnce(file);
    readingApiMock.importPlainTextContent.mockResolvedValueOnce({
      item: { id: "plain-text-item", title: "notes" },
      unit: { source_id: "plain_text:plain-text-item:0", title: "notes" },
    });

    await expect(pickAndImportDesktopLocalTextContent()).resolves.toMatchObject({
      item: { id: "plain-text-item" },
    });

    expect(desktopBridgeMock.pickFileFromDesktopDialog).toHaveBeenCalledWith({
      title: "Import Text",
      filters: [
        { name: "Text Files", extensions: ["txt", "md", "markdown"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    expect(readingApiMock.importPlainTextContent).toHaveBeenCalledWith({
      title: "notes",
      text: "One. Two.",
      fileName: "notes.txt",
      mimeType: "text/plain",
    });
  });
});
