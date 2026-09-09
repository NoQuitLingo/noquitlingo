// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getComicOcrItemJob, startComicOcrItemJob } from "../../api/comic";
import { getSourceSummary } from "../../api/navDashboard";
import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";
import { VisualReadingCollectionPanel } from "./VisualReadingCollectionPanel";

vi.mock("../../api/navDashboard", () => ({
  getSourceSummary: vi.fn(),
}));

vi.mock("../../api/comic", () => ({
  getComicOcrItemJob: vi.fn(),
  startComicOcrItemJob: vi.fn(),
}));

const visualReadingSummary: Awaited<ReturnType<typeof getSourceSummary>> = {
  schema_version: "1.0",
  collections: {
    reading: { count: 0, previews: [] },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": {
      count: 1,
      previews: [
        {
          id: "comic:book-one",
          source_type: "comic",
          item_id: "book-one",
          title: "Book One",
          subtitle: "CBZ",
          stat: "10 pages",
          thumbnail_url: "https://example.com/book-one.jpg",
        },
      ],
    },
  },
};

describe("VisualReadingCollectionPanel cover actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSourceSummary).mockResolvedValue(visualReadingSummary);
    vi.mocked(getComicOcrItemJob).mockResolvedValue({ job: null });
    vi.mocked(startComicOcrItemJob).mockResolvedValue({
      failed_targets: 0,
      job_id: 7,
      no_text_targets: 0,
      processed_targets: 0,
      progress_percent: 0,
      ready_targets: 0,
      scope: "item",
      source_id: "comic:book-one:0",
      source_type: "comic",
      status: "queued",
      total_targets: 10,
      trigger: "manual_item_batch",
    });
  });

  it("uses shared translucent cover action styling for expanded OCR actions", async () => {
    render(
      <VisualReadingCollectionPanel
        collectionDescription="Visual sources"
        collectionTitle="Visual Reading"
        onBack={vi.fn()}
        onNavigateMode={vi.fn()}
        onOpenSource={vi.fn()}
        sourceId={null}
      />,
    );

    await screen.findByText("Book One");
    const triggerButton = screen.getByRole("button", {
      name: /comic actions/i,
    });
    for (const className of coverOverlayActionMenuButtonClass.split(" ")) {
      expect(triggerButton.className).toContain(className);
    }

    fireEvent.click(triggerButton);

    expect(screen.getByRole("menu").className).toContain("bg-transparent");
    const closeButton = screen.getByRole("menuitem", {
      name: /close comic actions/i,
    });
    const ocrButton = screen.getByRole("menuitem", { name: /ocr all pages/i });
    for (const className of coverOverlayActionMenuButtonClass.split(" ")) {
      expect(closeButton.className).toContain(className);
      expect(ocrButton.className).toContain(className);
    }
  });
});
