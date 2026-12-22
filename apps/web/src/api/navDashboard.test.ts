import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigationContinueItem } from "@noquitlingo/shared/client-cache";
import {
  emptySourceSummary,
  loadDesktopNavigationCatalog,
  mergeDesktopAudiobooksIntoSourceSummary,
  retainAudiobookContinueOrigin,
} from "./navDashboard";

const mocks = vi.hoisted(() => ({ shares: vi.fn(), catalog: vi.fn() }));
vi.mock("./audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: mocks.shares,
}));
vi.mock("./audiobook", async (original) => ({
  ...(await original<typeof import("./audiobook")>()),
  listDesktopLocalAudiobooks: mocks.catalog,
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.shares.mockResolvedValue(false);
});

describe("Desktop Home presentation adapter", () => {
  it.each([
    [
      "audiobook:book",
      "/audiobook/book?track=0",
      "/audiobook/book?track=0&origin=remote",
    ],
    [
      "audiobook:local:book",
      "/audiobook/book#chapter",
      "/audiobook/book?origin=local#chapter",
    ],
    [
      "audiobook:book",
      "/audiobook/book?origin=auto",
      "/audiobook/book?origin=auto",
    ],
  ])("retains route origin for %s %s", (id, path, expected) => {
    const item: NavigationContinueItem = {
      id,
      path,
      source_type: "audiobook",
      content_id: "book",
      title: "Book",
      mode: "audiobook_casual",
    };
    expect(retainAudiobookContinueOrigin(item).path).toBe(expected);
  });

  it("does not scan an already shared Local-Only plane or a retired runtime", async () => {
    mocks.shares.mockResolvedValueOnce(true);
    await expect(loadDesktopNavigationCatalog(() => true)).resolves.toBeNull();
    await expect(loadDesktopNavigationCatalog(() => false)).resolves.toBeNull();
    expect(mocks.catalog).not.toHaveBeenCalled();
  });

  it("loads the independent device catalog without fetching backend Home resources", async () => {
    const catalog = { items: [], sharesActiveBackend: false };
    mocks.catalog.mockResolvedValue(catalog);
    await expect(loadDesktopNavigationCatalog(() => true)).resolves.toBe(
      catalog,
    );
    expect(mocks.catalog).toHaveBeenCalledOnce();
  });

  it("merges proven mirrors but keeps same-ID distinct editions separate", () => {
    const summary = emptySourceSummary();
    summary.collections.audiobook = {
      count: 2,
      previews: [
        {
          id: "audiobook:same-id",
          source_type: "audiobook",
          item_id: "same-id",
          title: "Remote edition",
          subtitle: "Remote Author",
        },
        {
          id: "audiobook:mirror",
          source_type: "audiobook",
          item_id: "mirror",
          title: "Remote mirror",
          subtitle: "Mirror Author",
          canonical_id: "urn:uuid:mirror",
          track_count: 2,
        },
      ],
    };
    const merged = mergeDesktopAudiobooksIntoSourceSummary(
      summary,
      [
        {
          id: "same-id",
          title: "Device edition",
          author: "Device Author",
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
          id: "mirror",
          title: "Device mirror",
          catalog_key: "local:mirror",
          availability: ["local"],
          origin: "local",
          canonical_id: "urn:uuid:mirror",
          track_count: 2,
        },
      ],
      { previewLimit: 5 },
    );
    expect(merged.collections.audiobook.count).toBe(4);
    expect(merged.collections.audiobook.previews).toMatchObject([
      {
        id: "audiobook:local:same-id",
        title: "Device edition",
        subtitle: "Device Author",
        audiobook_origin: "local",
      },
      {
        id: "audiobook:local:device-only",
        title: "Device only",
        subtitle: null,
        audiobook_origin: "local",
      },
      {
        id: "audiobook:mirror",
        title: "Device mirror",
        subtitle: "Mirror Author",
        audiobook_origin: "auto",
        audiobook_availability: ["local", "remote"],
      },
      {
        id: "audiobook:same-id",
        subtitle: "Remote Author",
        audiobook_origin: "remote",
      },
    ]);
    expect(summary.collections.audiobook.count).toBe(2);
  });

  it("does not double-count the same media plane", () => {
    const summary = emptySourceSummary();
    expect(
      mergeDesktopAudiobooksIntoSourceSummary(summary, [], {
        sharesActiveBackend: true,
      }),
    ).toBe(summary);
  });
});
