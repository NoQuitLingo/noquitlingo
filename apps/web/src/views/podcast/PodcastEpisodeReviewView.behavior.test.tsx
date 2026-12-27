import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  ClientReadCache,
  createCacheScope,
  playerCoreResource,
} from "@noquitlingo/shared/client-cache";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import { authService } from "@noquitlingo/api";
import {
  createPodcastBusinessFixture,
  localOperationCommand,
  podcastTestCache,
  preparedPodcastReview,
  retainedPodcastCore,
  type PodcastBusinessFixture,
} from "./testing/localPodcastFixture";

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
vi.mock("@noquitlingo/api", async (original) => {
  const actual = await original<typeof import("@noquitlingo/api")>();
  return {
    ...actual,
    apiGet: apiMocks.apiGet,
    apiPost: apiMocks.apiPost,
    podcastApi: { ...actual.podcastApi, getEpisode: apiMocks.getEpisode },
  };
});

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

let business: PodcastBusinessFixture;
const startOperations = async () =>
  (await business.storage.operations(apiMocks.cache.getScope()!, 100)).filter(
    (operation) =>
      operation.command === "learning.evidence" &&
      localOperationCommand(operation.payload).type === "podcast.start",
  );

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
    { wrapper: business.wrapper },
  );

describe("PodcastEpisodeReviewView recovery", () => {
  beforeEach(async () => {
    apiMocks.cache = podcastTestCache();
    business = await createPodcastBusinessFixture(apiMocks.cache);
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
      retainedPodcastCore(await apiMocks.getContentPlayerBundle()),
    );
    apiMocks.getEpisode.mockReset();
    apiMocks.apiGet.mockReset();
    apiMocks.apiPost.mockReset();
    apiMocks.apiPost.mockRejectedValue(
      new Error("offline replay remains pending"),
    );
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
    business.dispose();
    apiMocks.cache.dispose();
    authService.setSessionScope(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("restores transcript context while remote playback is pending, retaining it on refresh failure without caching a review session", async () => {
    const user = userEvent.setup();
    apiMocks.apiGet.mockResolvedValue(
      preparedPodcastReview({
        signals: [
          {
            id: 7,
            signal_key: "podcast:8:7",
            sentence_text: "Target sentence.",
            sentence_index: 1,
            review_fail_count: 0,
          },
        ],
        progressState: { context_visible_signal_keys: ["podcast:8:7"] },
      }),
    );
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
    await waitFor(async () => expect(await startOperations()).toHaveLength(1));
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
    expect(await startOperations()).toHaveLength(1);
    expect(screen.queryByText(/secret transport/)).toBeNull();
    const stored = await apiMocks.cache.usage();
    expect(stored.entries).toBe(1);
    apiMocks.apiGet.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      const scope = createCacheScope(
        "https://other-backend.test",
        "account-a",
      )!;
      authService.setSessionScope(scope);
      apiMocks.cache.setScope(scope);
    });
    expect(screen.queryByText("Saved context.")).toBeNull();
    expect(screen.queryByText("Target sentence.")).toBeNull();
    expect(await startOperations()).toHaveLength(0);
  });

  it("uses an owned audio file while the transcript is pending and releases its object URL on unmount", async () => {
    apiMocks.apiGet.mockResolvedValue(
      preparedPodcastReview({
        title: "Downloaded review",
        signals: [
          {
            id: 7,
            sentence_text: "Target sentence.",
            sentence_index: 0,
            review_fail_count: 0,
          },
        ],
      }),
    );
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
    await waitFor(async () => expect(await startOperations()).toHaveLength(1));
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:owned-review-audio");
    vi.unstubAllGlobals();
  });

  it.each(["transcript", "status"])(
    "keeps owned audio healthy when the %s read fails, including on retry",
    async (failure) => {
      const user = userEvent.setup();
      apiMocks.apiGet.mockResolvedValue(
        preparedPodcastReview({
          title: "Downloaded review",
          signals: [
            {
              id: 7,
              sentence_text: "Target sentence.",
              sentence_index: 0,
              review_fail_count: 0,
            },
          ],
        }),
      );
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
        retainedPodcastCore(await apiMocks.getContentPlayerBundle()),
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
      expect(await startOperations()).toHaveLength(1);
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

    // Item and signals share one admitted prepared subject, once per attempt.
    await waitFor(() => expect(apiMocks.apiGet).toHaveBeenCalledTimes(2));
  });

  it("reacquires a failed prepared subject immediately on explicit retry and starts one durable session", async () => {
    apiMocks.apiGet
      .mockRejectedValueOnce(new Error("temporary provider failure"))
      .mockResolvedValue(
        preparedPodcastReview({
          signals: [
            {
              id: 7,
              signal_key: "podcast:8:7",
              sentence_text: "Recovered sentence.",
              sentence_index: 0,
              review_fail_count: 0,
            },
          ],
        }),
      );
    apiMocks.getContentPlayerBundle.mockResolvedValue({
      id: "podcast:8",
      source_type: "podcast",
      title: "Review episode",
      blocks: [],
    });
    renderReview();
    await screen.findByRole("alert");
    expect(apiMocks.apiGet).toHaveBeenCalledTimes(1);
    expect(await startOperations()).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Try Again" }));
    await screen.findByText("Recovered sentence.");
    await waitFor(async () => expect(await startOperations()).toHaveLength(1));
    expect(apiMocks.apiGet).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((await business.runtime.context()).scope).toBe(
      apiMocks.cache.getScope(),
    );
  });

  it("resumes the same SQL-owned review session after close/reopen with a NEW cache offline", async () => {
    apiMocks.apiGet.mockResolvedValue(
      preparedPodcastReview({
        signals: [
          {
            id: 7,
            signal_key: "podcast:8:7",
            sentence_text: "Retained sentence.",
            sentence_index: 0,
            review_fail_count: 0,
          },
        ],
      }),
    );
    apiMocks.getContentPlayerBundle.mockResolvedValue({
      id: "podcast:8",
      source_type: "podcast",
      title: "Review episode",
      blocks: [],
    });
    const first = renderReview();
    await screen.findByText("Retained sentence.");
    await waitFor(async () => expect(await startOperations()).toHaveLength(1));
    const [started] = await startOperations();
    const sessions = await (
      await business.runtime.context()
    ).query({ collection: "review-sessions", limit: 200 });
    expect(sessions.records).toHaveLength(1);
    first.unmount();
    await business.runtime.flush();
    apiMocks.queries.dispose();
    apiMocks.cache.dispose();
    apiMocks.cache = podcastTestCache();
    await business.reopen(apiMocks.cache, false);
    apiMocks.queries = createClientReadQueryClient(apiMocks.cache);
    const reads = apiMocks.apiGet.mock.calls.length;
    apiMocks.apiGet.mockRejectedValue(new Error("offline"));
    apiMocks.request.mockRejectedValue(new Error("offline"));
    renderReview();
    await screen.findByText("Retained sentence.");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Got it, next" }),
      ).not.toBeDisabled(),
    );
    expect(apiMocks.apiGet).toHaveBeenCalledTimes(reads);
    expect((await startOperations()).map((operation) => operation.id)).toEqual([
      started.id,
    ]);
    expect(
      (
        await (
          await business.runtime.context()
        ).query({ collection: "review-sessions", limit: 200 })
      ).records.map((row) => row.id),
    ).toEqual(sessions.records.map((row) => row.id));
  });

  it("keeps review content available when session start fails", async () => {
    const user = userEvent.setup();
    apiMocks.apiGet.mockResolvedValue(
      preparedPodcastReview({
        signals: [
          {
            id: 7,
            signal_key: "podcast:8:7",
            sentence_text: "A difficult sentence.",
            sentence_index: 0,
            review_fail_count: 0,
          },
        ],
      }),
    );
    apiMocks.getContentPlayerBundle.mockResolvedValue({
      id: "podcast:8",
      source_type: "podcast",
      title: "Review episode",
      blocks: [],
    });
    const apply = business.storage.apply.bind(business.storage);
    const failedStarts = vi.fn();
    vi.spyOn(business.storage, "apply").mockImplementation(
      async (scope, generation, batch) => {
        if (
          localOperationCommand(batch.operation?.payload).type ===
          "podcast.start"
        ) {
          failedStarts();
          throw new Error("SQL /sessions authorization=secret failed");
        }
        return apply(scope, generation, batch);
      },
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
    await waitFor(() => expect(failedStarts).toHaveBeenCalledTimes(2));
    expect(await startOperations()).toHaveLength(0);
  });
});
