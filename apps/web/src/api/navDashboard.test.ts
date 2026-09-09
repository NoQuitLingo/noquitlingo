import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  apiGet: vi.fn(),
}));
const desktopMock = vi.hoisted(() => ({
  isDesktopRuntime: vi.fn(),
}));
const audiobookMock = vi.hoisted(() => ({
  getAudiobookMirrorKey: vi.fn(
    (item: { id: string; canonical_id?: string; track_count?: number }) =>
      item.canonical_id &&
      typeof item.track_count === "number" &&
      Number.isInteger(item.track_count) &&
      item.track_count > 0
        ? `${encodeURIComponent(item.id)}:${encodeURIComponent(item.canonical_id)}:${item.track_count}`
        : null,
  ),
  listDesktopLocalAudiobooks: vi.fn(),
}));
const localContentMock = vi.hoisted(() => ({
  desktopLocalAudiobookSharesActiveBackend: vi.fn(),
}));

vi.mock("./auth", () => authMock);
vi.mock("./audiobook", () => audiobookMock);
vi.mock("./audiobookLocalContent", () => localContentMock);
vi.mock("../utils/desktopBridge", () => desktopMock);

import {
  getContinueItems,
  mergeDesktopAudiobooksIntoSourceSummary,
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getPodcastFeeds,
  getSourceSummary,
} from "./navDashboard";

describe("navDashboard API adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    desktopMock.isDesktopRuntime.mockReturnValue(false);
    audiobookMock.listDesktopLocalAudiobooks.mockResolvedValue(null);
    localContentMock.desktopLocalAudiobookSharesActiveBackend.mockResolvedValue(
      false,
    );
  });

  it("delegates dashboard data to shared backend endpoints", async () => {
    authMock.apiGet.mockResolvedValue({ items: [] });

    await getEpubCatalog();
    await getContinueItems();
    await getSourceSummary({ collection: "reading", previewLimit: 2 });
    await getPodcastFeeds();
    await getEpubUnitsWithStatus("book-1");

    expect(authMock.apiGet).toHaveBeenCalledWith("/api/content/catalog/epub");
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/continue?limit=20",
    );
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/source-summary?collection=reading&preview_limit=2",
    );
    expect(authMock.apiGet).toHaveBeenCalledWith("/api/podcast/feeds");
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/units/epub?item_id=book-1&include_status=true",
    );
  });

  it("requests device-local continue entries only from Desktop", async () => {
    authMock.apiGet.mockResolvedValue({ items: [] });
    desktopMock.isDesktopRuntime.mockReturnValue(true);

    await getContinueItems();

    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/continue?limit=20&include_device_local=true",
    );
  });

  it("treats legacy active-backend audiobook continue routes as remote", async () => {
    authMock.apiGet.mockResolvedValue({
      items: [
        {
          id: "audiobook:AlicesAdventuresInWonderland",
          source_type: "audiobook",
          content_id: "AlicesAdventuresInWonderland",
          mode: "audiobook_casual",
          title: "Alice's Adventures in Wonderland",
          path: "/audiobook/AlicesAdventuresInWonderland?track=0",
        },
        {
          id: "audiobook:local:device-book",
          source_type: "audiobook",
          content_id: "device-book",
          mode: "audiobook_casual",
          title: "Device Book",
          path: "/audiobook/device-book?track=2&origin=local",
        },
      ],
    });

    await expect(getContinueItems()).resolves.toMatchObject({
      items: [
        {
          path: "/audiobook/AlicesAdventuresInWonderland?track=0&origin=remote",
        },
        { path: "/audiobook/device-book?track=2&origin=local" },
      ],
    });
  });

  it("augments Desktop source-summary with only the local content plane", async () => {
    desktopMock.isDesktopRuntime.mockReturnValue(true);
    const summary = {
      schema_version: "1",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 1, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };
    authMock.apiGet.mockResolvedValue(summary);
    audiobookMock.listDesktopLocalAudiobooks.mockResolvedValue({
      items: [
        {
          id: "device-book",
          title: "Device Book",
          catalog_key: "local:device-book",
          availability: ["local"],
          origin: "local",
        },
      ],
      sharesActiveBackend: false,
    });

    const result = await getSourceSummary({ previewLimit: 5 });

    expect(result.collections.audiobook).toMatchObject({
      count: 2,
      previews: [
        {
          id: "audiobook:local:device-book",
          audiobook_origin: "local",
        },
      ],
    });
    expect(audiobookMock.listDesktopLocalAudiobooks).toHaveBeenCalledTimes(1);
    expect(authMock.apiGet).toHaveBeenCalledTimes(2);
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/source-summary?preview_limit=5",
    );
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/content/source-summary?collection=audiobook&preview_limit=5000",
    );
  });

  it("uses the full indexed audiobook summary to merge mirrors omitted from home previews", async () => {
    desktopMock.isDesktopRuntime.mockReturnValue(true);
    const collections = {
      reading: { count: 0, previews: [] },
      podcast: { count: 0, previews: [] },
      audiobook: {
        count: 2,
        previews: [
          {
            id: "audiobook:remote-only",
            source_type: "audiobook",
            item_id: "remote-only",
            title: "Remote only",
          },
        ],
      },
      "visual-reading": { count: 0, previews: [] },
    };
    authMock.apiGet.mockImplementation(async (path: string) =>
      path.includes("collection=audiobook")
        ? {
            schema_version: "1",
            collections: {
              ...collections,
              audiobook: {
                count: 2,
                previews: [
                  ...collections.audiobook.previews,
                  {
                    id: "audiobook:mirror",
                    source_type: "audiobook",
                    item_id: "mirror",
                    title: "Remote mirror",
                    canonical_id: "urn:uuid:mirror",
                    track_count: 1,
                  },
                ],
              },
            },
          }
        : { schema_version: "1", collections },
    );
    audiobookMock.listDesktopLocalAudiobooks.mockResolvedValue({
      items: [
        {
          id: "mirror",
          title: "Device mirror",
          canonical_id: "urn:uuid:mirror",
          track_count: 1,
          catalog_key: "local:mirror",
          availability: ["local"],
          origin: "local",
        },
      ],
      sharesActiveBackend: false,
    });

    const result = await getSourceSummary({ previewLimit: 5 });

    expect(result.collections.audiobook).toMatchObject({
      count: 2,
      previews: [
        {
          id: "audiobook:mirror",
          title: "Device mirror",
          audiobook_origin: "auto",
          audiobook_availability: ["local", "remote"],
        },
        { id: "audiobook:remote-only", audiobook_origin: "remote" },
      ],
    });
  });

  it("keeps Desktop-local audiobooks visible when remote source-summary fails", async () => {
    desktopMock.isDesktopRuntime.mockReturnValue(true);
    authMock.apiGet.mockRejectedValue(new Error("cloud offline"));
    audiobookMock.listDesktopLocalAudiobooks.mockResolvedValue({
      items: [
        {
          id: "offline-book",
          title: "Offline Book",
          catalog_key: "local:offline-book",
          availability: ["local"],
          origin: "local",
        },
      ],
      sharesActiveBackend: false,
    });

    const result = await getSourceSummary({ previewLimit: 5 });

    expect(result.collections.audiobook).toMatchObject({
      count: 1,
      previews: [
        {
          id: "audiobook:local:offline-book",
          title: "Offline Book",
        },
      ],
    });
  });

  it("does not scan the shared Local-Only content plane during source-summary", async () => {
    desktopMock.isDesktopRuntime.mockReturnValue(true);
    localContentMock.desktopLocalAudiobookSharesActiveBackend.mockResolvedValue(
      true,
    );
    const summary = {
      schema_version: "1",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: { count: 1, previews: [] },
        "visual-reading": { count: 0, previews: [] },
      },
    };
    authMock.apiGet.mockResolvedValue(summary);

    await expect(getSourceSummary({ previewLimit: 5 })).resolves.toBe(summary);

    expect(audiobookMock.listDesktopLocalAudiobooks).not.toHaveBeenCalled();
  });

  it("merges explicitly mirrored Desktop audiobooks in the remote summary", () => {
    const summary: Parameters<
      typeof mergeDesktopAudiobooksIntoSourceSummary
    >[0] = {
      schema_version: "1",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: {
          count: 2,
          previews: [
            {
              id: "audiobook:same-id",
              source_type: "audiobook",
              item_id: "same-id",
              title: "Remote edition",
            },
            {
              id: "audiobook:mirrored",
              source_type: "audiobook",
              item_id: "mirrored",
              title: "Remote mirror",
              canonical_id: "urn:uuid:mirrored",
              track_count: 2,
            },
          ],
        },
        "visual-reading": { count: 0, previews: [] },
      },
    };

    const merged = mergeDesktopAudiobooksIntoSourceSummary(
      summary,
      [
        {
          id: "same-id",
          title: "Device edition",
          catalog_key: "local:same-id",
          availability: ["local"],
          origin: "local",
        },
        {
          id: "device-only",
          title: "Device only",
          catalog_key: "local:device-only",
          availability: ["local"],
          origin: "local",
        },
        {
          id: "mirrored",
          title: "Device mirror",
          canonical_id: "urn:uuid:mirrored",
          track_count: 2,
          catalog_key: "local:mirrored",
          availability: ["local"],
          origin: "local",
        },
      ],
      { previewLimit: 5, sharesActiveBackend: false },
    );

    expect(merged.collections.audiobook.count).toBe(4);
    expect(merged.collections.audiobook.previews).toMatchObject([
      {
        id: "audiobook:local:same-id",
        title: "Device edition",
        subtitle: "This computer",
      },
      {
        id: "audiobook:local:device-only",
        title: "Device only",
        subtitle: "This computer",
      },
      {
        id: "audiobook:mirrored",
        title: "Device mirror",
        subtitle: "This computer + remote server",
        audiobook_origin: "auto",
        audiobook_availability: ["local", "remote"],
      },
      {
        id: "audiobook:same-id",
        title: "Remote edition",
        subtitle: "Remote server",
        audiobook_origin: "remote",
        audiobook_availability: ["remote"],
      },
    ]);
  });

  it("uses the local catalog once when Desktop shares the active backend", () => {
    const summary: Parameters<
      typeof mergeDesktopAudiobooksIntoSourceSummary
    >[0] = {
      schema_version: "1",
      collections: {
        reading: { count: 0, previews: [] },
        podcast: { count: 0, previews: [] },
        audiobook: {
          count: 1,
          previews: [
            {
              id: "audiobook:device-book",
              source_type: "audiobook",
              item_id: "device-book",
              title: "Device book",
            },
          ],
        },
        "visual-reading": { count: 0, previews: [] },
      },
    };

    const merged = mergeDesktopAudiobooksIntoSourceSummary(
      summary,
      [
        {
          id: "device-book",
          title: "Device book",
          catalog_key: "local:device-book",
          availability: ["local"],
          origin: "auto",
        },
      ],
      { previewLimit: 5, sharesActiveBackend: true },
    );

    expect(merged.collections.audiobook).toEqual(summary.collections.audiobook);
  });

  it("omits optional source summary params when they are not provided", async () => {
    authMock.apiGet.mockResolvedValue({});

    await getSourceSummary();

    expect(authMock.apiGet).toHaveBeenCalledWith("/api/content/source-summary");
  });
});
