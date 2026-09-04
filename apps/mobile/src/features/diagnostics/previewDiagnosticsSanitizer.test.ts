import { describe, expect, it } from "vitest";

import { sanitizePreviewDiagnosticApiPath } from "./previewDiagnosticsSanitizer";

describe("sanitizePreviewDiagnosticApiPath", () => {
  it("keeps allowlisted static routes while stripping queries", () => {
    expect(
      sanitizePreviewDiagnosticApiPath(
        "/api/content/bundle?source_id=epub%3Aprivate-title%3A1",
      ),
    ).toBe("/api/content/bundle");
    expect(
      sanitizePreviewDiagnosticApiPath("/api/voice/captions/capability"),
    ).toBe("/api/voice/captions/capability");
  });

  it("replaces dictionary terms and source ids with route placeholders", () => {
    expect(
      sanitizePreviewDiagnosticApiPath(
        "/api/dictionary/sources/lookup/hello?source_id=free_ecdict",
      ),
    ).toBe("/api/dictionary/sources/lookup/{value}");
    expect(
      sanitizePreviewDiagnosticApiPath(
        "/api/dictionary/sources/private-source/lookup/private-word",
      ),
    ).toBe("/api/dictionary/sources/{value}/lookup/{value}");
  });

  it("normalizes optional dynamic suffixes without a trailing slash", () => {
    expect(
      sanitizePreviewDiagnosticApiPath("/api/content-review/items/private-id"),
    ).toBe("/api/content-review/items/{id}");
    expect(
      sanitizePreviewDiagnosticApiPath(
        "/api/content-review/items/private-id/complete",
      ),
    ).toBe("/api/content-review/items/{id}/complete");
    expect(
      sanitizePreviewDiagnosticApiPath("/api/content/audiobook/private-book"),
    ).toBe("/api/content/audiobook/{value}");
  });

  it("collapses unknown routes instead of guessing which segments are safe", () => {
    expect(
      sanitizePreviewDiagnosticApiPath("/api/future/private-user-value"),
    ).toBe("/api/unknown");
    expect(
      sanitizePreviewDiagnosticApiPath("https://example.test/private"),
    ).toBe("/api/unknown");
  });
});
