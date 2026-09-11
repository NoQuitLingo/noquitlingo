import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  playerCoreResource,
} from "@lumoralingo/shared/client-cache";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientReadQueryClient } from "@lumoralingo/shared";

import { ToastProvider } from "../../components/ui/Toast";

const apiMocks = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  statusRequest: vi.fn(),
  request: vi.fn(),
  getEpisode: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  getContentPlayerBundle: vi.fn(),
  resolvePodcastAudioSource: vi.fn(),
}));

vi.mock("../../api/auth", () => ({
  authFetch: (path: string, init: RequestInit) =>
    path === "/api/podcast/transcription-jobs/batch"
      ? apiMocks.statusRequest(path, init)
      : apiMocks.request(path, init),
  apiGet: apiMocks.apiGet,
  apiPost: apiMocks.apiPost,
  apiPut: apiMocks.apiPut,
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => apiMocks.cache,
  getWebClientReadQueryClient: () => apiMocks.queries.client,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  podcastApi: { getEpisode: apiMocks.getEpisode },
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
    apiMocks.cache = new ClientReadCache(createMemoryCacheStorage());
    apiMocks.cache.setScope("backend-a/account-a");
    apiMocks.queries = createClientReadQueryClient(apiMocks.cache);
    apiMocks.statusRequest.mockReset();
    apiMocks.statusRequest.mockImplementation(async () =>
      Response.json({
        jobs: {},
        transcripts: { 8: { revision: "legacy", available: true } },
      }),
    );
    apiMocks.request.mockReset();
    apiMocks.request.mockImplementation(async () =>
      Response.json({
        ...(await apiMocks.getContentPlayerBundle()),
        metadata: { transcript_revision: "legacy" },
      }),
    );
    apiMocks.getEpisode.mockReset();
    apiMocks.apiGet.mockReset();
    apiMocks.apiPost.mockReset();
    apiMocks.apiPut.mockReset();
    apiMocks.apiPut.mockResolvedValue({ ok: true });
    apiMocks.getContentPlayerBundle.mockReset();
    apiMocks.resolvePodcastAudioSource.mockReset();
    apiMocks.resolvePodcastAudioSource.mockResolvedValue({
      audioUrl: "",
      source: "remote",
    });
    apiMocks.getEpisode.mockRejectedValue(new Error("offline"));
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
      () => undefined,
    );
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    apiMocks.queries.dispose();
    apiMocks.cache.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("restores transcript context while remote playback is pending, retaining it on refresh failure without caching a review session", async () => {
    const user = userEvent.setup();
    apiMocks.apiGet.mockImplementation(async (url: string) =>
      url.endsWith("/signals")
        ? [
            {
              id: 7,
              signal_key: "podcast:8:7",
              sentence_text: "Target sentence.",
              sentence_index: 1,
              review_fail_count: 0,
            },
          ]
        : { id: 42, title: "Review episode", metadata: { episode_id: 8 } },
    );
    apiMocks.apiPost.mockResolvedValue({
      review_session_id: 12,
      progress_state: { context_visible_signal_keys: ["podcast:8:7"] },
    });
    const saved = {
      id: "podcast:8",
      source_type: "podcast",
      title: "Review episode",
      blocks: [
        {
          type: "audio_segment",
          text: "Saved context.",
          sentences: ["Saved context.", "Target sentence."],
          start_time: 0,
          end_time: 6,
        },
      ],
    };
    apiMocks.getContentPlayerBundle.mockResolvedValue(saved);
    await apiMocks.cache.read(
      playerCoreResource(apiMocks.request, {
        sourceType: "podcast",
        contentId: "8",
        locale: "en-US",
      }),
    );
    let failPlayback!: (reason: unknown) => void;
    apiMocks.getEpisode.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          failPlayback = reject;
        }),
    );
    renderReview();
    expect(await screen.findByText("Saved context.")).toBeVisible();
    expect(apiMocks.request).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(apiMocks.getEpisode).toHaveBeenCalledTimes(1));
    expect(apiMocks.apiPost).toHaveBeenCalledWith(
      "/api/content-review/items/42/sessions",
      {},
    );
    await act(async () => failPlayback(new Error("secret transport failed")));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "We couldn't load",
    );
    expect(screen.getByText("Saved context.")).toBeVisible();
    apiMocks.getContentPlayerBundle.mockRejectedValue(new Error("temporary"));
    await user.click(screen.getByRole("button", { name: "Try audio again" }));
    expect(screen.getByText("Saved context.")).toBeVisible();
    await waitFor(() => expect(apiMocks.getEpisode).toHaveBeenCalledTimes(2));
    expect(apiMocks.request).toHaveBeenCalledTimes(1);
    expect(apiMocks.apiPost).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/secret transport/)).toBeNull();
    const stored = await apiMocks.cache.usage();
    expect(stored.entries).toBe(1);
    apiMocks.apiGet.mockImplementation(() => new Promise(() => {}));
    await act(async () => apiMocks.cache.setScope("backend-b/account-a"));
    expect(screen.queryByText("Saved context.")).toBeNull();
    expect(screen.queryByText("Target sentence.")).toBeNull();
    expect(apiMocks.apiPost).toHaveBeenCalledTimes(1);
  });

  it("uses an owned audio file while the transcript is pending and releases its object URL on unmount", async () => {
    apiMocks.apiGet.mockImplementation(async (url: string) =>
      url.endsWith("/signals")
        ? [
            {
              id: 7,
              sentence_text: "Target sentence.",
              sentence_index: 0,
              review_fail_count: 0,
            },
          ]
        : { id: 42, title: "Downloaded review", metadata: { episode_id: 8 } },
    );
    apiMocks.apiPost.mockResolvedValue({ review_session_id: 12 });
    apiMocks.request.mockImplementation(() => new Promise(() => {}));
    apiMocks.resolvePodcastAudioSource.mockResolvedValue({
      audioUrl: "blob:owned-review-audio",
      source: "cache",
    });
    const revoke = vi.fn();
    vi.stubGlobal(
      "URL",
      class extends URL {
        static revokeObjectURL = revoke;
      },
    );
    const view = renderReview();
    await screen.findByText("Downloaded review");
    await waitFor(() =>
      expect(view.container.querySelector("audio")?.getAttribute("src")).toBe(
        "blob:owned-review-audio",
      ),
    );
    expect(apiMocks.getEpisode).not.toHaveBeenCalled();
    expect(apiMocks.apiPost).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:owned-review-audio");
    vi.unstubAllGlobals();
  });

  it.each(["transcript", "status"])(
    "keeps owned audio healthy when the %s read fails, including on retry",
    async (failure) => {
      const user = userEvent.setup();
      apiMocks.apiGet.mockImplementation(async (url: string) =>
        url.endsWith("/signals")
          ? [
              {
                id: 7,
                sentence_text: "Target sentence.",
                sentence_index: 0,
                review_fail_count: 0,
              },
            ]
          : { id: 42, title: "Downloaded review", metadata: { episode_id: 8 } },
      );
      apiMocks.apiPost.mockResolvedValue({ review_session_id: 12 });
      apiMocks.getContentPlayerBundle.mockResolvedValue({
        id: "podcast:8",
        source_type: "podcast",
        title: "Downloaded review",
        blocks: [
          {
            type: "audio_segment",
            text: "Target sentence.",
            sentences: ["Target sentence."],
            start_time: 0,
            end_time: 6,
          },
        ],
      });
      vi.stubGlobal(
        "URL",
        class extends URL {
          static revokeObjectURL = vi.fn();
        },
      );
      const failedRequest =
        failure === "transcript" ? apiMocks.request : apiMocks.statusRequest;
      failedRequest.mockImplementation(
        async () => new Response(null, { status: 503 }),
      );
      apiMocks.resolvePodcastAudioSource.mockResolvedValue({
        audioUrl: "blob:owned-review-audio",
        source: "cache",
      });
      const view = renderReview();
      const text =
        failure === "transcript"
          ? "We couldn't load the transcript. You can still listen. Try again."
          : "We couldn't update the transcript or content details. Your current content is still available. Try again.";
      await waitFor(() => expect(screen.getByText(text)).toBeVisible());
      await waitFor(() =>
        expect(view.container.querySelector("audio")?.getAttribute("src")).toBe(
          "blob:owned-review-audio",
        ),
      );
      expect(
        screen.queryByRole("button", { name: "Try audio again" }),
      ).toBeNull();
      const pauses = vi.mocked(HTMLMediaElement.prototype.pause).mock.calls
        .length;
      const audioReads = apiMocks.resolvePodcastAudioSource.mock.calls.length;
      const contentReads = apiMocks.request.mock.calls.length;
      apiMocks.request.mockImplementation(async () =>
        Response.json({
          ...(await apiMocks.getContentPlayerBundle()),
          metadata: { transcript_revision: "legacy" },
        }),
      );
      apiMocks.statusRequest.mockImplementation(async () =>
        Response.json({
          jobs: {},
          transcripts: { 8: { revision: "legacy", available: true } },
        }),
      );
      await user.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(screen.queryByText(text)).toBeNull());
      expect(apiMocks.request.mock.calls.length).toBeGreaterThan(contentReads);
      expect(view.container.querySelector("audio")?.getAttribute("src")).toBe(
        "blob:owned-review-audio",
      );
      expect(apiMocks.resolvePodcastAudioSource).toHaveBeenCalledTimes(
        audioReads,
      );
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(pauses);
      expect(apiMocks.getEpisode).not.toHaveBeenCalled();
      expect(apiMocks.apiPost).toHaveBeenCalledTimes(1);
    },
  );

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
