import { describe, expect, it } from "vitest";

import { buildReadingCollocationDiagnosticRows } from "./ReadingCollocationDiagnostics";

describe("reading collocation diagnostic rows", () => {
  it("reports bundle coverage and post-ready loader work", () => {
    expect(
      buildReadingCollocationDiagnosticRows({
        bootstrapEnabled: true,
        snapshot: {
          anchor_index: 42,
          anchor_source: "client_hint",
          start_index: 34,
          end_index: 57,
          requested_sentence_count: 24,
          cache_hit_count: 20,
          cache_miss_count: 4,
          entries: [],
        },
        request: {
          bundleRequestDurationMs: 286,
          collocationBootstrapRequested: true,
          collocationAnchorHint: 42,
        },
        loader: {
          initialEntryCount: 20,
          foregroundRequestCount: 1,
          publishWaveCount: 1,
        },
      }),
    ).toEqual([
      { label: "mode", value: "ON" },
      { label: "anchor", value: "client_hint:42" },
      { label: "range", value: "34-57" },
      { label: "coverage", value: "20/24" },
      { label: "bundle", value: "286ms" },
      { label: "seeded", value: "20" },
      { label: "requests", value: "1" },
      { label: "publishes", value: "1" },
    ]);
  });
});
