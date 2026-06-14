import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ReviewQueueSurface } from "./ReviewQueueSurface";

const noop = vi.fn();

describe("ReviewQueueSurface", () => {
  it("keeps review queue chrome constrained within the full-screen background", () => {
    const html = renderToString(
      <ReviewQueueSurface
        currentItem={{
          id: 1,
          source_id: "epub:book:0",
          sentence_text: "A compact review sentence.",
          highlighted_items: [],
          difficulty_type: "vocabulary",
          interval_days: 1,
          repetition: 0,
        }}
        currentIndex={0}
        queueLength={1}
        showTopNavSlot={false}
        onBack={noop}
        onPlayAudio={noop}
        onToggleContext={noop}
        onUndoRedo={noop}
        onRefreshQueue={noop}
        onStartRandomReview={noop}
        onWordClick={noop}
        onForgot={noop}
        onRate={noop}
        onHelpResponse={noop}
        onRetryHelp={noop}
        onSkipHelp={noop}
      />,
    );

    expect(html).toContain("mx-auto flex w-full max-w-5xl");
    expect(html).toContain("mx-auto flex min-h-0 w-full max-w-5xl");
  });
});
