import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { ReadingCollocationDiagnostics } from "./ReadingCollocationDiagnostics";

describe("ReadingCollocationDiagnostics", () => {
  it("expands Preview evidence and saves the next-open mode", () => {
    const onToggleNextOpen = jest.fn();

    render(
      <ReadingCollocationDiagnostics
        visible
        sourceId="epub:book:1"
        bootstrapEnabled
        snapshot={{
          anchor_index: 42,
          anchor_source: "client_hint",
          start_index: 34,
          end_index: 57,
          requested_sentence_count: 24,
          cache_hit_count: 20,
          cache_miss_count: 4,
          entries: [],
        }}
        request={{
          bundleRequestDurationMs: 286,
          collocationBootstrapRequested: true,
          collocationAnchorHint: 42,
        }}
        loader={{
          initialEntryCount: 20,
          foregroundRequestCount: 1,
          publishWaveCount: 1,
        }}
        onToggleNextOpen={onToggleNextOpen}
      />,
    );

    fireEvent.press(
      screen.getByLabelText("Open reading collocation diagnostics"),
    );

    expect(screen.getByText("epub:book:1")).toBeTruthy();
    expect(screen.getByText("20/24")).toBeTruthy();
    expect(screen.getByText("286ms")).toBeTruthy();

    fireEvent.press(
      screen.getByLabelText("Use collocation bootstrap off next open"),
    );
    expect(onToggleNextOpen).toHaveBeenCalledTimes(1);
  });
});
