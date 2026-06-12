import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import ReaderView from "./ReaderView";

vi.mock("../content/shared/CollocationDifficultySwitch", () => ({
  default: () => <div data-testid="collocation-difficulty-switch" />,
}));

describe("ReaderView toolbar", () => {
  it("keeps the empty wordbook label on one line on narrow mobile toolbars", () => {
    const html = renderToString(
      <MemoryRouter>
        <ReaderView
          article={{
            id: "epub:book:1",
            source_type: "epub",
            title: "Test Article",
            blocks: [{ type: "paragraph", sentences: ["A short sentence."] }],
            sentence_count: 1,
            metadata: { content_profile: "prose", progress_unit: "sentence" },
          }}
          visibleCount={0}
          setVisibleCount={() => undefined}
          showWordlistHighlights={false}
          setShowWordlistHighlights={() => undefined}
          wordbookSize={0}
          highlightedWordCount={0}
          selectedWord={null}
          onWordClick={() => undefined}
          markerModeEnabled={false}
          setMarkerModeEnabled={() => undefined}
          onBackToLibrary={() => undefined}
          onImageClick={() => undefined}
          onSweep={() => undefined}
        />
      </MemoryRouter>,
    );

    expect(html).toMatch(
      /class="[^"]*whitespace-nowrap[^"]*"[^>]*>No wordbook imported<\/span>/,
    );
  });

  it("reserves the fixed review sidebar rail for non-virtualized reading", () => {
    const html = renderToString(
      <MemoryRouter>
        <ReaderView
          article={{
            id: "epub:book:1",
            source_type: "epub",
            title: "Fallback Article",
            blocks: [],
            sentences: ["A fallback sentence."],
            sentence_count: 1,
            metadata: { content_profile: "prose", progress_unit: "sentence" },
          }}
          visibleCount={1}
          setVisibleCount={() => undefined}
          showWordlistHighlights={false}
          setShowWordlistHighlights={() => undefined}
          wordbookSize={0}
          highlightedWordCount={0}
          selectedWord={null}
          onWordClick={() => undefined}
          markerModeEnabled={false}
          setMarkerModeEnabled={() => undefined}
          onBackToLibrary={() => undefined}
          onImageClick={() => undefined}
          onSweep={() => undefined}
          reviewWorkspaceHeader={<div>Article Review</div>}
        />
      </MemoryRouter>,
    );

    expect(html).toContain("lg:pr-[21rem]");
    expect(html).toContain("xl:pr-[23rem]");
  });
});
