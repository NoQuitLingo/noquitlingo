import { beforeEach, describe, expect, it, vi } from "vitest";

import { apiDelete, apiGet, apiPost } from "./auth";
import {
  createContentAnnotation,
  deleteContentAnnotation,
  getContentAnnotations,
} from "./contentAnnotations";

vi.mock("./auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;

describe("contentAnnotations api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists PDF annotations through the revision-bound endpoint", async () => {
    await getContentAnnotations("pdf", "pdf:book-one:0", DOCUMENT_REVISION);

    expect(apiGet).toHaveBeenCalledWith(
      `/api/content/annotations?source_type=pdf&source_id=pdf%3Abook-one%3A0&document_revision=${encodeURIComponent(DOCUMENT_REVISION)}`,
    );
  });

  it("creates and deletes PDF highlight annotations", async () => {
    await createContentAnnotation({
      source_type: "pdf",
      source_id: "pdf:book-one:0",
      annotation_type: "highlight",
      page_index: 2,
      text: "selected phrase",
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      color: "blue",
    });
    await deleteContentAnnotation(42);

    expect(apiPost).toHaveBeenCalledWith("/api/content/annotations", {
      source_type: "pdf",
      source_id: "pdf:book-one:0",
      annotation_type: "highlight",
      page_index: 2,
      text: "selected phrase",
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      color: "blue",
    });
    expect(apiDelete).toHaveBeenCalledWith("/api/content/annotations/42");
  });

  it("keeps PDF annotation mutations on the shared content annotations endpoint", async () => {
    await getContentAnnotations("pdf", "pdf:book-one:0");
    await createContentAnnotation({
      source_type: "pdf",
      source_id: "pdf:book-one:0",
      annotation_type: "highlight",
      page_index: 2,
      text: "selected phrase",
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      color: "blue",
    });
    await deleteContentAnnotation(7);

    expect(apiGet).toHaveBeenCalledWith(
      "/api/content/annotations?source_type=pdf&source_id=pdf%3Abook-one%3A0",
    );
    expect(apiPost).toHaveBeenCalledWith("/api/content/annotations", {
      source_type: "pdf",
      source_id: "pdf:book-one:0",
      annotation_type: "highlight",
      page_index: 2,
      text: "selected phrase",
      rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
      color: "blue",
    });
    expect(apiDelete).toHaveBeenCalledWith("/api/content/annotations/7");
  });
});
