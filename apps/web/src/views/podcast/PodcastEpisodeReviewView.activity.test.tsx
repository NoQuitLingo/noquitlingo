/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/Toast";

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { podcastProxyPlaybackEnabled: false } },
  }),
}));

import PodcastEpisodeReviewView from "./PodcastEpisodeReviewView";

const activityProbe = createCurrentActivityTestProbe();

function findRecentItem(type: string) {
  return activityProbe.getContext().recent.find((item) => item.type === type);
}

describe("PodcastEpisodeReviewView Current Activity", () => {
  beforeEach(() => {
    activityProbe.clear();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
      () => undefined,
    );
  });

  afterEach(() => {
    cleanup();
    activityProbe.clear();
    vi.restoreAllMocks();
  });

  it("records answer and replay actions for the learner's review actions", async () => {
    render(
      <ToastProvider>
        <MemoryRouter>
          <PodcastEpisodeReviewView
            item={{ id: 17, title: "Context review episode" }}
            signals={[
              {
                id: 3,
                signal_key: "podcast:17:3",
                sentence_text: "Please play this difficult line again.",
                sentence_index: 3,
                review_fail_count: 0,
                start_time_seconds: 10,
                end_time_seconds: 14,
              },
            ]}
          />
        </MemoryRouter>
      </ToastProvider>,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: /Please play this difficult line again\./,
      }),
    );
    expect(findRecentItem("review.context_revealed.v1")).toMatchObject({
      domain: "review",
      payload: expect.objectContaining({
        trigger: "sentence_reveal",
        reviewMode: "podcast",
      }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Still Unclear" }));

    expect(findRecentItem("review.response_recorded.v1")).toMatchObject({
      domain: "review",
      payload: expect.objectContaining({
        action: "still_unclear",
        kind: "answer",
        reviewMode: "podcast",
      }),
    });
    expect(findRecentItem("review.context_revealed.v1")).toMatchObject({
      domain: "review",
      payload: expect.objectContaining({
        reviewMode: "podcast",
        trigger: "still_unclear",
      }),
    });
    await waitFor(() =>
      expect(findRecentItem("media.segment_replayed.v1")).toMatchObject({
        domain: "media",
        payload: expect.objectContaining({
          segmentIndex: 3,
          triggerDetail: "still_unclear",
        }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Got it, next" }));
    await waitFor(() =>
      expect(
        activityProbe
          .getContext()
          .recent.find(
            (item) =>
              item.type === "review.response_recorded.v1" &&
              item.payload?.action === "got_it",
          ),
      ).toMatchObject({
        domain: "review",
        payload: expect.objectContaining({
          action: "got_it",
          kind: "correction",
          reviewMode: "podcast",
        }),
      }),
    );
    expect(findRecentItem("review.item_advanced.v1")).toMatchObject({
      domain: "review",
      payload: expect.objectContaining({
        reviewMode: "podcast",
        queueCompleted: true,
      }),
    });
  });
});
