import { contentProgressApi } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { readingApiMock, desktopBridgeMock, contentProgressAdapterMock } =
  vi.hoisted(() => ({
    readingApiMock: {
      getEpubCatalog: vi.fn(),
      getEpubUnitsWithStatus: vi.fn(),
      getReadingBundle: vi.fn(),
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
} from "./readingContentAdapter";

describe("readingContentAdapter", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("uses remote reading APIs outside desktop Local-Only mode", async () => {
    readingApiMock.getEpubCatalog.mockResolvedValueOnce({ items: [] });
    readingApiMock.getEpubUnitsWithStatus.mockResolvedValueOnce({ units: [] });
    readingApiMock.getReadingBundle.mockResolvedValueOnce({
      id: "epub:book:0",
    });

    await getReadingCatalog();
    await getReadingUnitsWithStatus("book", { limit: 10, offset: 0 });
    await getReadingBundle("epub:book:0", { includeSentences: false });

    expect(readingApiMock.getEpubCatalog).toHaveBeenCalled();
    expect(readingApiMock.getEpubUnitsWithStatus).toHaveBeenCalledWith("book", {
      limit: 10,
      offset: 0,
    });
    expect(readingApiMock.getReadingBundle).toHaveBeenCalledWith(
      "epub:book:0",
      { includeSentences: false },
    );
  });

  it("keeps reading content reads on EPUB APIs in Local-Only mode", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    readingApiMock.getEpubCatalog.mockResolvedValueOnce({
      items: [{ id: "epub-item-1", source_type: "epub" }],
    });
    readingApiMock.getEpubUnitsWithStatus.mockResolvedValueOnce({
      units: [{ source_id: "epub:epub-item-1:0" }],
      total_units: 1,
    });
    readingApiMock.getReadingBundle.mockResolvedValueOnce({
      id: "epub:epub-item-1:0",
      source_type: "epub",
      title: "Local",
      blocks: [],
    });

    await expect(getReadingCatalog(settings)).resolves.toMatchObject({
      items: [{ id: "epub-item-1", source_type: "epub" }],
    });
    await expect(
      getReadingUnitsWithStatus(
        "epub-item-1",
        { limit: 80, offset: 0 },
        settings,
      ),
    ).resolves.toMatchObject({ total_units: 1 });
    await expect(
      getReadingBundle("epub:epub-item-1:0", {}, settings),
    ).resolves.toMatchObject({ source_type: "epub" });

    expect(readingApiMock.getEpubUnitsWithStatus).toHaveBeenCalledWith(
      "epub-item-1",
      { limit: 80, offset: 0 },
    );
    expect(readingApiMock.getReadingBundle).toHaveBeenCalledWith(
      "epub:epub-item-1:0",
      {},
    );
  });

  it("marks reading progress with the source type provided by the caller", async () => {
    contentProgressAdapterMock.putProgress.mockResolvedValueOnce({
      source_type: "epub",
      source_id: "epub:item-1:0",
      anchor: { kind: "sentence", index: 4 },
      updated_at: "2026-07-02T00:00:00.000Z",
    });

    await markReadingUnitCompleted({
      sourceId: "epub:item-1:0",
      sourceType: "epub",
      anchorKind: "sentence",
      total: 5,
      settings: { desktopRuntimeMode: "local-only" },
    });

    expect(contentProgressAdapterMock.putProgress).toHaveBeenCalledWith(
      {
        source_type: "epub",
        source_id: "epub:item-1:0",
        anchor: { kind: "sentence", index: 4 },
      },
      { desktopRuntimeMode: "local-only" },
    );
  });

  it.each([null, { desktopRuntimeMode: "local-only" as const }])(
    "replays Mark Read only against the displayed directory revision (%j)",
    async (settings) => {
      const anchor = { kind: "sentence" as const, index: 4 };
      const progress = {
        source_type: "epub" as const,
        source_id: "epub:item-1:0",
        anchor,
        is_completed: false,
        updated_at: "2026-07-02T00:00:00.000Z",
      };
      const resolution = {
        ...progress,
        requested_source_id: progress.source_id,
        total: 5,
        document_revision: "current-directory",
        content_version: "content-token",
        progress_version: "progress-token",
        progress,
      };
      const resolve = vi
        .spyOn(contentProgressApi, "resolveReadingProgress")
        .mockResolvedValue(resolution);
      const replay = vi
        .spyOn(contentProgressApi, "replayReadingProgress")
        .mockResolvedValue(progress);
      const completion = {
        sourceId: progress.source_id,
        anchorKind: anchor.kind,
        total: 5,
        settings,
      };

      await expect(
        markReadingUnitCompleted({
          ...completion,
          directoryRevision: "old-directory",
        }),
      ).rejects.toThrow("chapter changed");
      expect(replay).not.toHaveBeenCalled();
      await expect(
        markReadingUnitCompleted({
          ...completion,
          directoryRevision: "current-directory",
        }),
      ).resolves.toBe(progress);
      expect(resolve).toHaveBeenLastCalledWith({
        source_type: "epub",
        source_id: progress.source_id,
        anchor,
      });
      expect(replay).toHaveBeenCalledExactlyOnceWith({
        source_type: "epub",
        source_id: progress.source_id,
        anchor,
        document_revision: "current-directory",
        content_version: "content-token",
        progress_version: "progress-token",
      });
      expect(contentProgressAdapterMock.putProgress).not.toHaveBeenCalled();
    },
  );

  it("does not expose desktop plain text import from reading content", () => {
    expect(desktopBridgeMock.pickFileFromDesktopDialog).not.toHaveBeenCalled();
  });
});
