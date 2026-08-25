/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/Toast";

const learningContextMocks = vi.hoisted(() => ({
  emitLearningContextEvent: vi.fn(),
}));

vi.mock("../../utils/learningContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/learningContext")>()),
  emitLearningContextEvent: learningContextMocks.emitLearningContextEvent,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { podcastProxyPlaybackEnabled: false } },
  }),
}));

import PodcastEpisodeReviewView from "./PodcastEpisodeReviewView";

describe("PodcastEpisodeReviewView Context", () => {
  beforeEach(() => {
    learningContextMocks.emitLearningContextEvent.mockClear();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
      () => undefined,
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("emits answer and replay events for the learner's review actions", async () => {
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
    expect(learningContextMocks.emitLearningContextEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "review.context_revealed.v1",
        payload: expect.objectContaining({
          sequence: 1,
          trigger: "sentence_reveal",
        }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Still unclear" }));

    expect(learningContextMocks.emitLearningContextEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "review.answer_submitted.v1",
        sourceId: "web:podcast-review",
        payload: expect.objectContaining({
          action: "still_unclear",
          kind: "answer",
        }),
      }),
    );
    expect(learningContextMocks.emitLearningContextEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "review.context_revealed.v1",
        sourceId: "web:podcast-review",
        payload: expect.objectContaining({
          reviewSessionId: "preview-17",
          reviewMode: "podcast",
          sequence: 2,
          trigger: "still_unclear",
        }),
      }),
    );
    expect(learningContextMocks.emitLearningContextEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "media.segment_replayed.v1",
        sourceId: "web:podcast-review",
        payload: expect.objectContaining({
          segmentIndex: 3,
          triggerDetail: "still_unclear",
        }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Got it, next" }));
    await waitFor(() =>
      expect(
        learningContextMocks.emitLearningContextEvent,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "review.answer_submitted.v1",
          sourceId: "web:podcast-review",
          payload: expect.objectContaining({
            action: "got_it",
            kind: "correction",
            reviewSessionId: "preview-17",
          }),
        }),
      ),
    );
    expect(learningContextMocks.emitLearningContextEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "review.item_advanced.v1",
        sourceId: "web:podcast-review",
        payload: expect.objectContaining({
          reviewSessionId: "preview-17",
          reviewMode: "podcast",
          queueCompleted: true,
        }),
      }),
    );
  });
});
