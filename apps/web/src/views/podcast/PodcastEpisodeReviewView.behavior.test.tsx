import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/Toast";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  getContentPlayerBundle: vi.fn(),
  resolvePodcastAudioSource: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  apiGet: apiMocks.apiGet,
  apiPost: apiMocks.apiPost,
  apiPut: apiMocks.apiPut,
}));

vi.mock("../../api/contentPlayer", () => ({
  getContentPlayerBundle: apiMocks.getContentPlayerBundle,
}));

vi.mock("../player/podcastAudioSource", () => ({
  resolvePodcastAudioSource: apiMocks.resolvePodcastAudioSource,
}));

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { podcastProxyPlaybackEnabled: false } },
  }),
}));

import PodcastEpisodeReviewView from "./PodcastEpisodeReviewView";

const renderReview = () =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={["/podcast-review/42"]}>
        <Routes>
          <Route
            path="/podcast-review/:itemId"
            element={<PodcastEpisodeReviewView />}
          />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );

describe("PodcastEpisodeReviewView recovery", () => {
  beforeEach(() => {
    apiMocks.apiGet.mockReset();
    apiMocks.apiPost.mockReset();
    apiMocks.apiPut.mockReset();
    apiMocks.getContentPlayerBundle.mockReset();
    apiMocks.resolvePodcastAudioSource.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a safe retryable state when the review item cannot load", async () => {
    const user = userEvent.setup();
    apiMocks.apiGet.mockRejectedValue(
      new Error("GET C:\\private\\review.json?token=secret failed"),
    );

    renderReview();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Podcast review unavailable");
    expect(alert).toHaveTextContent(
      "We couldn't load this podcast review. Try again.",
    );
    expect(screen.queryByText(/private|token=secret|GET C:/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try Again" }));

    await waitFor(() => expect(apiMocks.apiGet).toHaveBeenCalledTimes(4));
  });

  it("keeps review content available when session start fails", async () => {
    const user = userEvent.setup();
    apiMocks.apiGet.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith("/signals")
          ? [
              {
                id: 7,
                signal_key: "podcast:8:7",
                sentence_text: "A difficult sentence.",
                sentence_index: 0,
                review_fail_count: 0,
              },
            ]
          : {
              id: 42,
              title: "Review episode",
              metadata: { episode_id: 8 },
            },
      ),
    );
    apiMocks.getContentPlayerBundle.mockResolvedValue({
      id: "podcast:8",
      source_type: "podcast",
      title: "Review episode",
      blocks: [],
    });
    apiMocks.apiPost.mockRejectedValue(
      new Error("POST /sessions authorization=secret failed"),
    );

    renderReview();

    expect(await screen.findByText("Review episode")).toBeVisible();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "We couldn't start this podcast review. Try again.",
    );
    expect(screen.getByText("A difficult sentence.")).toBeVisible();
    expect(
      screen.queryByRole("navigation", { name: "Review modes" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/authorization=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try Again" }));
    await waitFor(() => expect(apiMocks.apiPost).toHaveBeenCalledTimes(2));
  });
});
