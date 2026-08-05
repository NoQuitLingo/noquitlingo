import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiPostMock } = vi.hoisted(() => ({
  apiPostMock: vi.fn(),
}));

vi.mock("./auth", () => ({
  apiPost: apiPostMock,
}));

import { libraryCollectionAI } from "./libraryCollectionAI";

const fingerprint = "a".repeat(64);
const collectionFingerprint = "b".repeat(64);

describe("libraryCollectionAI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPostMock.mockResolvedValue({ schema_version: "1.0" });
  });

  it("calls the initial preview and apply endpoints", async () => {
    const controller = new AbortController();
    const previewPayload = {
      source_id: "builtin:reading:local",
      instruction: "Group by topic",
    };
    const applyPayload = {
      ...previewPayload,
      inventory_fingerprint: fingerprint,
      collections: [
        {
          title: "Technology",
          summary: "Technology books",
          item_ids: ["book-1"],
        },
      ],
    };

    await libraryCollectionAI.preview(previewPayload, controller.signal);
    await libraryCollectionAI.apply(applyPayload, controller.signal);

    expect(apiPostMock).toHaveBeenNthCalledWith(
      1,
      "/api/content/library-collections/ai/preview",
      previewPayload,
      { signal: controller.signal },
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      "/api/content/library-collections/ai/apply",
      applyPayload,
      { signal: controller.signal },
    );
  });

  it("calls the pending preview and apply endpoints", async () => {
    const previewPayload = { source_id: "builtin:reading:local" };
    const applyPayload = {
      source_id: "builtin:reading:local",
      inventory_fingerprint: fingerprint,
      collection_fingerprint: collectionFingerprint,
      pending_item_ids: ["book-2"],
      existing_assignments: [
        { collection_key: "intent:technology", item_ids: ["book-2"] },
      ],
      proposed_collections: [],
    };

    await libraryCollectionAI.previewPending(previewPayload);
    await libraryCollectionAI.applyPending(applyPayload);

    expect(apiPostMock).toHaveBeenNthCalledWith(
      1,
      "/api/content/library-collections/ai/pending/preview",
      previewPayload,
      undefined,
    );
    expect(apiPostMock).toHaveBeenNthCalledWith(
      2,
      "/api/content/library-collections/ai/pending/apply",
      applyPayload,
      undefined,
    );
  });
});
