import { describe, expect, it } from "vitest";

import { sanitizeReadingDiagnosticApiPath } from "./previewDiagnosticsSanitizer";

describe("sanitizeReadingDiagnosticApiPath", () => {
  it("keeps allowlisted static Reading routes while stripping queries", () => {
    expect(
      sanitizeReadingDiagnosticApiPath(
        "/api/content/bundle?source_id=epub%3Aprivate-title%3A1",
      ),
    ).toBe("/api/content/bundle");
  });

  it("replaces dictionary terms and source ids with route placeholders", () => {
    expect(
      sanitizeReadingDiagnosticApiPath(
        "/api/dictionary/sources/lookup/hello?source_id=free_ecdict",
      ),
    ).toBe("/api/dictionary/sources/lookup/{value}");
    expect(
      sanitizeReadingDiagnosticApiPath(
        "/api/dictionary/sources/private-source/lookup/private-word",
      ),
    ).toBe("/api/dictionary/sources/{value}/lookup/{value}");
  });

  it("normalizes optional dynamic suffixes without leaving a trailing slash", () => {
    expect(
      sanitizeReadingDiagnosticApiPath("/api/content-review/items/private-id"),
    ).toBe("/api/content-review/items/{id}");
    expect(
      sanitizeReadingDiagnosticApiPath(
        "/api/content-review/items/private-id/complete",
      ),
    ).toBe("/api/content-review/items/{id}/complete");
    expect(
      sanitizeReadingDiagnosticApiPath("/api/content/audiobook/private-book"),
    ).toBe("/api/content/audiobook/{value}");
  });

  it("collapses unknown routes instead of guessing which segments are safe", () => {
    expect(
      sanitizeReadingDiagnosticApiPath("/api/future/private-user-value"),
    ).toBe("/api/unknown");
    expect(
      sanitizeReadingDiagnosticApiPath("https://example.test/private"),
    ).toBe("/api/unknown");
  });
});
