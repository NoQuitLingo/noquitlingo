import { describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import { ToastProvider } from "../../components/ui/Toast";
import PodcastEpisodeReviewView from "./PodcastEpisodeReviewView";

describe("PodcastEpisodeReviewView", () => {
  it("renders current progress and the active difficult sentence", () => {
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

    expect(html.replace(/<!-- -->/g, "")).toContain("1 / 1");
    expect(html).toContain("Hard line");
  });
});
