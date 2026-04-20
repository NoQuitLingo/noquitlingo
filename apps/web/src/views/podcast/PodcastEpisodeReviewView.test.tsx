import { describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import { ToastProvider } from "../../components/ui/Toast";
import PodcastEpisodeReviewView from "./PodcastEpisodeReviewView";
import { getAutoplaySignalKey } from "./podcastReviewAutoplay";

describe("PodcastEpisodeReviewView", () => {
  it("waits for audio readiness before auto-playing a review signal", () => {
    expect(
      getAutoplaySignalKey({
        audioReady: false,
        reviewComplete: false,
        activeSignalKey: "podcast:1:2",
        lastAutoplayKey: null,
      }),
    ).toBeNull();

    expect(
      getAutoplaySignalKey({
        audioReady: true,
        reviewComplete: false,
        activeSignalKey: "podcast:1:2",
        lastAutoplayKey: null,
      }),
    ).toBe("podcast:1:2");

    expect(
      getAutoplaySignalKey({
        audioReady: true,
        reviewComplete: false,
        activeSignalKey: "podcast:1:2",
        lastAutoplayKey: "podcast:1:2",
      }),
    ).toBeNull();
  });

  it("renders progress without revealing the active sentence transcript by default", () => {
    const html = renderToString(
      <ToastProvider>
        <MemoryRouter>
          <PodcastEpisodeReviewView
            item={{ id: 1, title: "Episode" }}
            signals={[
              {
                id: 1,
                signal_key: "podcast:1:2",
                sentence_text: "Hard line",
                sentence_index: 2,
                review_fail_count: 0,
              },
            ]}
            currentIndex={0}
          />
        </MemoryRouter>
      </ToastProvider>,
    );

    const normalizedHtml = html.replace(/<!-- -->/g, "").replace(/\s+/g, " ");

    expect(normalizedHtml).toContain("1 / 1");
    expect(normalizedHtml).toContain(
      "Click to open a hero-style subtitle focus. Use",
    );
    expect(normalizedHtml).toContain("Back");
    expect(normalizedHtml).toContain("Still unclear");
    expect(normalizedHtml).toContain("to replay and mark it as difficult.");
    expect(normalizedHtml).toContain("Hard line");
    expect(normalizedHtml).not.toContain("Transcript Context");
  });
});
