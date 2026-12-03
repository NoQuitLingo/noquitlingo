import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { renderToString } from "react-dom/server";

import { ToastProvider } from "../../components/ui/Toast";
import PodcastEpisodeReviewView, {
  buildPodcastReviewProgressState,
  resolvePodcastReviewResumeState,
} from "./PodcastEpisodeReviewView";
import { getAutoplaySignalKey } from "./podcastReviewAutoplay";

// Preview-only SSR chrome, not a learning/session restoration fixture.
vi.mock("../../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@lumoralingo/shared/client-cache");
  const { createClientReadQueryClient } =
    await import("@lumoralingo/shared/client-cache/react-query");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  const queries = createClientReadQueryClient(cache);
  return {
    getWebClientCache: () => cache,
    getWebClientReadQueryClient: () => queries.client,
  };
});
vi.mock("../../hooks/useReviewActivityTracker", () => ({
  useReviewActivityTracker: () => ({
    recordInteraction: vi.fn(),
    flush: vi.fn(),
    stop: vi.fn(),
    sessionCompleted: vi.fn(),
  }),
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: {
        podcastProxyPlaybackEnabled: false,
      },
    },
  }),
}));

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

  it("resolves resume state from the saved active signal and preserved session state", () => {
    const state = resolvePodcastReviewResumeState({
      signals: [
        {
          id: 1,
          signal_key: "podcast:7:2",
          sentence_text: "First",
          sentence_index: 2,
          review_fail_count: 0,
        },
        {
          id: 2,
          signal_key: "podcast:7:5",
          sentence_text: "Second",
          sentence_index: 5,
          review_fail_count: 0,
        },
      ],
      progressState: {
        review_type: "podcast_episode",
        active_signal_key: "podcast:7:5",
        completed_signal_keys: ["podcast:7:2"],
        session_fail_counts: { "podcast:7:5": 1 },
        revealed_signal_keys: ["podcast:7:5"],
        context_visible_signal_keys: ["podcast:7:5"],
        review_complete: false,
      },
    });

    expect(state.currentIndex).toBe(1);
    expect(state.completedSignalKeys).toEqual(["podcast:7:2"]);
    expect(state.sessionFailCounts).toEqual({ "podcast:7:5": 1 });
    expect(state.revealedSignalKeys).toEqual(["podcast:7:5"]);
    expect(state.contextVisibleSignalKeys).toEqual(["podcast:7:5"]);
    expect(state.reviewComplete).toBe(false);
  });

  it("falls back to the first incomplete signal when the saved active signal no longer exists", () => {
    const state = resolvePodcastReviewResumeState({
      signals: [
        {
          id: 1,
          signal_key: "podcast:8:2",
          sentence_text: "First",
          sentence_index: 2,
          review_fail_count: 0,
        },
        {
          id: 2,
          signal_key: "podcast:8:5",
          sentence_text: "Second",
          sentence_index: 5,
          review_fail_count: 0,
        },
      ],
      progressState: {
        review_type: "podcast_episode",
        active_signal_key: "podcast:8:99",
        completed_signal_keys: ["podcast:8:2"],
        session_fail_counts: {},
        revealed_signal_keys: [],
        context_visible_signal_keys: [],
        review_complete: false,
      },
    });

    expect(state.currentIndex).toBe(1);
    expect(state.reviewComplete).toBe(false);
  });

  it("builds a progress payload from the current review state", () => {
    const progressState = buildPodcastReviewProgressState({
      signals: [
        {
          id: 1,
          signal_key: "podcast:8:2",
          sentence_text: "First",
          sentence_index: 2,
          review_fail_count: 0,
        },
        {
          id: 2,
          signal_key: "podcast:8:5",
          sentence_text: "Second",
          sentence_index: 5,
          review_fail_count: 0,
        },
      ],
      currentIndex: 1,
      completedSignalKeys: ["podcast:8:2"],
      sessionFailCounts: { "podcast:8:5": 2 },
      revealedKeys: new Set(["podcast:8:5"]),
      contextVisibleKeys: new Set(["podcast:8:5"]),
      reviewComplete: false,
    });

    expect(progressState).toEqual({
      review_type: "podcast_episode",
      active_signal_key: "podcast:8:5",
      completed_signal_keys: ["podcast:8:2"],
      session_fail_counts: { "podcast:8:5": 2 },
      revealed_signal_keys: ["podcast:8:5"],
      context_visible_signal_keys: ["podcast:8:5"],
      review_complete: false,
    });
  });
});
