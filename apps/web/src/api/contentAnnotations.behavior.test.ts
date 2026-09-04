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
const highlightPayload = {
  source_type: "pdf" as const,
  source_id: "pdf:book-one:0",
  annotation_type: "highlight" as const,
  document_revision: DOCUMENT_REVISION,
  page_index: 2,
  text: "selected phrase",
  rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
  color: "blue" as const,
};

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

  it("creates and deletes revision-bound PDF highlights", async () => {
    await createContentAnnotation(highlightPayload);
    await deleteContentAnnotation(42, DOCUMENT_REVISION);

    expect(apiPost).toHaveBeenCalledWith(
      "/api/content/annotations",
      highlightPayload,
    );
    expect(apiDelete).toHaveBeenCalledWith(
      `/api/content/annotations/42?document_revision=${encodeURIComponent(DOCUMENT_REVISION)}`,
    );
  });

  it("keeps PDF annotation mutations on the shared endpoint", async () => {
    await getContentAnnotations("pdf", "pdf:book-one:0");
    await createContentAnnotation(highlightPayload);
    await deleteContentAnnotation(7, DOCUMENT_REVISION);

    expect(apiGet).toHaveBeenCalledWith(
      "/api/content/annotations?source_type=pdf&source_id=pdf%3Abook-one%3A0",
    );
    expect(apiPost).toHaveBeenCalledWith(
      "/api/content/annotations",
      highlightPayload,
    );
    expect(apiDelete).toHaveBeenCalledWith(
      `/api/content/annotations/7?document_revision=${encodeURIComponent(DOCUMENT_REVISION)}`,
    );
  });
});
