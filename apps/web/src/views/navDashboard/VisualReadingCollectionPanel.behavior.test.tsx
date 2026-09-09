import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getSourceSummary } from "../../api/navDashboard";
import { getComicOcrItemJob, startComicOcrItemJob } from "../../api/comic";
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

const renderPanel = () =>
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

describe("VisualReadingCollectionPanel OCR jobs", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.mocked(getSourceSummary).mockResolvedValue(visualReadingSummary);
    vi.mocked(getComicOcrItemJob).mockResolvedValue({ job: null });
    vi.mocked(startComicOcrItemJob).mockResolvedValue({
      job_id: 7,
      source_id: "comic:book-one:0",
      source_type: "comic",
      scope: "item",
      trigger: "manual_item_batch",
      status: "queued",
      total_targets: 10,
      processed_targets: 0,
      ready_targets: 0,
      no_text_targets: 0,
      failed_targets: 0,
      progress_percent: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows OCR progress on the comic cover", async () => {
    vi.mocked(getComicOcrItemJob).mockResolvedValue({
      job: {
        job_id: 7,
        source_id: "comic:book-one:0",
        source_type: "comic",
        scope: "item",
        trigger: "manual_item_batch",
        status: "processing",
        total_targets: 10,
        processed_targets: 4,
        ready_targets: 3,
        no_text_targets: 1,
        failed_targets: 0,
        progress_percent: 40,
      },
    });

    renderPanel();

    expect(await screen.findByText("OCR 40%")).toBeInTheDocument();
    expect(getComicOcrItemJob).toHaveBeenCalledWith(
      "comic:book-one:0",
      expect.any(Object),
    );
  });

  it("shows OCR failed when a completed job has no successful page results", async () => {
    vi.mocked(getComicOcrItemJob).mockResolvedValue({
      job: {
        job_id: 7,
        source_id: "comic:book-one:0",
        source_type: "comic",
        scope: "item",
        trigger: "manual_item_batch",
        status: "completed",
        total_targets: 10,
        processed_targets: 10,
        ready_targets: 0,
        no_text_targets: 0,
        failed_targets: 10,
        progress_percent: 100,
      },
    });

    renderPanel();

    expect(await screen.findByText("OCR failed")).toBeInTheDocument();
    expect(screen.queryByText("OCR ready")).not.toBeInTheDocument();
  });

  it("starts an OCR-all-pages job from the card action menu", async () => {
    const user = userEvent.setup();
    renderPanel();

    await screen.findByText("Book One");
    await user.click(screen.getByRole("button", { name: /comic actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /ocr all pages/i }));

    await waitFor(() => {
      expect(startComicOcrItemJob).toHaveBeenCalledWith(
        "comic:book-one:0",
        "Book One",
      );
    });
  });

  it("does not start overlapping OCR job status polls for one source", async () => {
    vi.mocked(getComicOcrItemJob)
      .mockResolvedValueOnce({
        job: {
          job_id: 7,
          source_id: "comic:book-one:0",
          source_type: "comic",
          scope: "item",
          trigger: "manual_item_batch",
          status: "processing",
          total_targets: 10,
          processed_targets: 4,
          ready_targets: 3,
          no_text_targets: 1,
          failed_targets: 0,
          progress_percent: 40,
        },
      })
      .mockImplementation(() => new Promise(() => undefined));

    renderPanel();

    expect(await screen.findByText("OCR 40%")).toBeInTheDocument();
    expect(getComicOcrItemJob).toHaveBeenCalledTimes(1);

    await new Promise((resolve) => window.setTimeout(resolve, 4500));
    expect(getComicOcrItemJob).toHaveBeenCalledTimes(2);
  }, 8000);

  it("opens image-page EPUBs through the comic reader", async () => {
    const user = userEvent.setup();
    const onNavigateMode = vi.fn();
    vi.mocked(getSourceSummary).mockResolvedValue({
      ...visualReadingSummary,
      collections: {
        ...visualReadingSummary.collections,
        "visual-reading": {
          count: 1,
          previews: [
            {
              id: "comic:image-pages",
              source_type: "comic",
              item_id: "image-pages",
              title: "Image Pages",
              subtitle: "EPUB comic",
              stat: "12 pages",
            },
          ],
        },
      },
    });

    render(
      <VisualReadingCollectionPanel
        collectionDescription="Visual sources"
        collectionTitle="Visual Reading"
        onBack={vi.fn()}
        onNavigateMode={onNavigateMode}
        onOpenSource={vi.fn()}
        sourceId="comic:image-pages"
      />,
    );

    expect(
      await screen.findByRole("heading", { name: "Image Pages" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Visual Reader/i }));

    expect(onNavigateMode).toHaveBeenCalledWith("/comic/image-pages");
  });
});
