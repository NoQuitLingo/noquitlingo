import * as React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost, authService } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  authService: {
    authFetch: vi.fn(),
  },
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet,
  apiPost,
  authService,
  reviewApi: {
    getQueue: (limit: number) => apiGet(`/api/review/queue?limit=${limit}`),
    getRandom: (limit: number) => apiGet(`/api/review/random?limit=${limit}`),
    getStats: () => apiGet("/api/review/stats"),
    getItem: (itemId: number) => apiGet(`/api/review/item/${itemId}`),
    getContext: (itemId: number, options?: RequestInit) =>
      apiGet(`/api/review/context/${itemId}`, options),
    complete: (itemId: number, action: string) =>
      apiPost("/api/review/complete", { item_id: itemId, action }),
    correct: (itemId: number, transitionId: number, action: string) =>
      apiPost("/api/review/correct", {
        item_id: itemId,
        transition_id: transitionId,
        action,
      }),
  },
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import {
  useReviewQueue,
  type ReviewExplanationHandlers,
} from "./useReviewQueue";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("useReviewQueue assistance streaming", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/review/queue")) {
        return {
          items: [
            {
              id: 101,
              sentence_index: 0,
              sentence_text: "The quick fox jumps.",
              highlighted_items: ["quick"],
              source_id: "epub:book:1",
              difficulty_type: "word",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              is_first_review: true,
            },
          ],
        };
      }
      if (url === "/api/review/stats") {
        return { total_items: 1, due_items: 1, total_reviews: 0 };
      }
      throw new Error(`Unexpected apiGet ${url}`);
    });
    apiPost.mockResolvedValue({});
  });

  it("keeps a controlled chapter owner dormant and retires the previous item before loading another", async () => {
    let props = { enabled: false, itemId: undefined as number | undefined };
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue(props);
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
    });
    expect(apiGet).not.toHaveBeenCalled();
    apiGet.mockResolvedValueOnce({
      id: 101,
      sentence_text: "First.",
      highlighted_items: [],
      eligible: true,
    });
    await act(async () => {
      props = { enabled: true, itemId: 101 };
      renderer.update(<Harness />);
    });
    expect(review.currentItem?.id).toBe(101);
    let resolve!: (item: unknown) => void;
    apiGet.mockImplementationOnce(
      () =>
        new Promise((value) => {
          resolve = value;
        }),
    );
    await act(async () => {
      props = { enabled: true, itemId: 102 };
      renderer.update(<Harness />);
    });
    expect(review.currentItem).toBeUndefined();
    await act(async () => {
      resolve({
        id: 102,
        sentence_text: "Second.",
        highlighted_items: [],
        eligible: true,
      });
    });
    expect(review.currentItem?.id).toBe(102);
    await act(async () => {
      props = { enabled: false, itemId: undefined };
      renderer.update(<Harness />);
    });
    expect(review.currentItem).toBeUndefined();
    expect(apiGet.mock.calls.map((call) => call[0])).toEqual([
      "/api/review/item/101",
      "/api/review/item/102",
    ]);
    act(() => renderer.unmount());
  });

  it("distinguishes failed queue admission from a successfully empty queue and recovers on explicit retry", async () => {
    const failure = new Error("queue preparation unavailable");
    apiGet.mockRejectedValueOnce(failure);
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue();
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
      await flushPromises();
    });
    expect(review.loading).toBe(false);
    expect(review.queue).toEqual([]);
    expect(review.queueError).toBe(failure);
    await act(async () => {
      await review.refreshQueue();
    });
    expect(review.queueError).toBeNull();
    expect(review.currentItem?.id).toBe(101);
    act(() => renderer.unmount());
  });

  it("retains the opened question and exposes a refresh failure instead of pretending the queue completed", async () => {
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue();
      return null;
    }
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<Harness />);
      await flushPromises();
    });
    const opened = review.currentItem;
    const failure = new Error("refresh unavailable");
    apiGet.mockRejectedValueOnce(failure);
    await act(async () => {
      await review.refreshQueue();
    });
    expect(review.loading).toBe(false);
    expect(review.currentItem).toBe(opened);
    expect(review.queue).toHaveLength(1);
    expect(review.queueError).toBe(failure);
    act(() => renderer.unmount());
  });

  it("publishes one session start when Strict Mode replays effects", async () => {
    const onObservation = vi.fn();

    function Harness() {
      useReviewQueue({ onObservation });
      return null;
    }

    await act(async () => {
      create(
        <React.StrictMode>
          <Harness />
        </React.StrictMode>,
      );
      await flushPromises();
    });

    expect(
      onObservation.mock.calls.filter(
        ([observation]) => observation.type === "session_started",
      ),
    ).toHaveLength(1);
  });

  it("uses an injected streamer so assistance content updates before completion", async () => {
    let handlersRef: ReviewExplanationHandlers | null = null;
    const streamExplanation = vi.fn((_request, handlers) => {
      handlersRef = handlers;
      handlers.onChunk("**quick** means fast");
      return vi.fn();
    });
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ streamExplanation });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });

    act(() => {
      review.handleForgot();
    });
    await act(async () => {
      await flushPromises();
    });

    expect(streamExplanation).toHaveBeenCalledOnce();
    expect(review.showHelpPanel).toBe(true);
    expect(review.isLoadingHelp).toBe(true);
    expect(review.helpContent).toBe("**quick** means fast");

    act(() => {
      handlersRef?.onChunk("\n- It describes speed.");
      handlersRef?.onDone();
    });
    await act(async () => {
      await flushPromises();
    });

    expect(review.isLoadingHelp).toBe(false);
    expect(review.helpContent).toBe(
      "**quick** means fast\n- It describes speed.",
    );
  });

  it("retains the low-level same-transition correction command", async () => {
    apiPost
      .mockResolvedValueOnce({
        item_id: 101,
        transition_id: 301,
        action: "remembered",
        rating: "Good",
        answered_at: "2026-08-10T00:00:00Z",
        next_due_at: "2026-08-13T00:00:00Z",
        corrected_at: null,
      })
      .mockResolvedValueOnce({
        item_id: 101,
        transition_id: 301,
        action: "easy",
        rating: "Easy",
        answered_at: "2026-08-10T00:00:00Z",
        next_due_at: "2026-08-17T00:00:00Z",
        corrected_at: "2026-08-10T00:00:05Z",
      });
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue();
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.handleAction("remembered");
    });

    expect(review.currentItem?.id).toBe(101);
    expect(review.selectedAction).toBe("remembered");
    expect(apiPost).toHaveBeenLastCalledWith("/api/review/complete", {
      item_id: 101,
      action: "remembered",
    });

    await act(async () => {
      await review.handleAction("easy");
    });

    expect(review.currentItem?.id).toBe(101);
    expect(review.selectedAction).toBe("easy");
    expect(apiPost).toHaveBeenLastCalledWith("/api/review/correct", {
      item_id: 101,
      transition_id: 301,
      action: "easy",
    });
  });

  it.each(["remembered", "easy"] as const)(
    "saves %s once and automatically advances, rejecting a stale card handler",
    async (action) => {
      const originalGet = apiGet.getMockImplementation()!;
      apiGet.mockImplementation(async (url: string) => {
        const data = await originalGet(url);
        if (url.startsWith("/api/review/queue")) {
          data.items.push({
            ...data.items[0],
            id: 102,
            sentence_text: "The fox rests.",
          });
        }
        return data;
      });
      const onObservation = vi.fn();
      let review!: ReturnType<typeof useReviewQueue>;
      function Harness() {
        review = useReviewQueue({ onObservation });
        return null;
      }
      await act(async () => {
        create(<Harness />);
        await flushPromises();
      });
      const answerFirstCard = review.handleAnswer;
      await act(async () => {
        expect(await answerFirstCard(action)).toBe(true);
      });
      expect(apiPost).toHaveBeenCalledExactlyOnceWith("/api/review/complete", {
        item_id: 101,
        action,
      });
      expect(review.currentItem?.id).toBe(102);
      expect(review.currentIndex).toBe(1);
      expect(review.selectedAction).toBeNull();
      expect(onObservation.mock.calls.map(([event]) => event.type)).toEqual([
        "session_started",
        "response_recorded",
        "item_advanced",
      ]);
      await act(async () => {
        expect(await answerFirstCard(action)).toBe(false);
      });
      expect(apiPost).toHaveBeenCalledOnce();
      expect(review.currentIndex).toBe(1);
    },
  );

  it("waits for saving, blocks rapid repeated taps, and advances only once", async () => {
    const originalGet = apiGet.getMockImplementation()!;
    apiGet.mockImplementation(async (url: string) => {
      const data = await originalGet(url);
      if (url.startsWith("/api/review/queue"))
        data.items.push({ ...data.items[0], id: 102 });
      return data;
    });
    let resolveSave!: (value: unknown) => void;
    apiPost.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue();
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    let saving!: Promise<boolean>;
    act(() => {
      saving = review.handleAnswer("remembered");
      void review.handleAnswer("easy");
    });
    expect(review.isSubmitting).toBe(true);
    expect(review.currentItem?.id).toBe(101);
    expect(apiPost).toHaveBeenCalledOnce();
    await act(async () => {
      resolveSave({ transition_id: 301 });
      await saving;
    });
    expect(review.currentItem?.id).toBe(102);
    expect(review.isSubmitting).toBe(false);
    expect(apiPost).toHaveBeenCalledOnce();
  });

  it("keeps a failed answer on the card and allows a successful retry", async () => {
    apiPost.mockRejectedValueOnce(new Error("Network request failed"));
    const onObservation = vi.fn();
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue({ onObservation });
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      expect(await review.handleAnswer("easy")).toBe(false);
    });
    expect(review.currentItem?.id).toBe(101);
    expect(review.selectedAction).toBeNull();
    expect(review.submissionError).toBeInstanceOf(Error);
    expect(review.isSubmitting).toBe(false);
    expect(onObservation.mock.calls.map(([event]) => event.type)).toEqual([
      "session_started",
    ]);
    apiGet.mockResolvedValue({ items: [] });
    await act(async () => {
      expect(await review.handleAnswer("easy")).toBe(true);
    });
    expect(review.queue).toEqual([]);
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(
      apiPost.mock.calls.every(([url]) => url === "/api/review/complete"),
    ).toBe(true);
    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "session_completed",
        reviewedItemCount: 1,
      }),
    );
  });

  it("retries a failed next-batch load without resubmitting the accepted answer", async () => {
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue();
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    apiGet.mockRejectedValueOnce(new Error("Network request failed"));
    await act(async () => {
      expect(await review.handleAnswer("remembered")).toBe(true);
    });
    expect(review.currentItem?.id).toBe(101);
    expect(review.selectedAction).toBe("remembered");
    expect(review.submissionError).toBeNull();
    expect(review.advanceError).toBe(true);
    apiGet.mockResolvedValue({ items: [] });
    await act(async () => {
      expect(await review.handleNext()).toBe(true);
    });
    expect(review.queue).toEqual([]);
    expect(review.advanceError).toBe(false);
    expect(apiPost).toHaveBeenCalledOnce();
  });

  it("does not advance a refreshed session when an older save finishes", async () => {
    let resolveSave!: (value: unknown) => void;
    apiPost.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue();
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    let saving!: Promise<boolean>;
    act(() => {
      saving = review.handleAnswer("remembered");
    });
    await act(async () => {
      await review.refreshQueue();
    });
    const refreshedSession = review.reviewSessionId;
    await act(async () => {
      resolveSave({ transition_id: 301 });
      expect(await saving).toBe(false);
    });
    expect(review.reviewSessionId).toBe(refreshedSession);
    expect(review.currentIndex).toBe(0);
    expect(review.currentItem?.id).toBe(101);
    expect(review.selectedAction).toBeNull();
  });

  it("keeps an accepted answer successful when optional telemetry throws", async () => {
    apiPost.mockResolvedValueOnce({
      item_id: 101,
      transition_id: 304,
      action: "remembered",
      rating: "Good",
      answered_at: "2026-08-10T00:00:00Z",
      next_due_at: "2026-08-13T00:00:00Z",
      corrected_at: null,
    });
    const onAnswerAccepted = vi.fn(() => {
      throw new Error("telemetry unavailable");
    });
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ onAnswerAccepted });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    let accepted = false;
    await act(async () => {
      accepted = await review.handleAction("remembered");
    });

    expect(accepted).toBe(true);
    expect(review.selectedAction).toBe("remembered");
    expect(review.submissionError).toBeNull();
    expect(onAnswerAccepted).toHaveBeenCalledOnce();
  });

  it("persists Forgot before opening answer-revealing help", async () => {
    const order: string[] = [];
    apiPost.mockImplementationOnce(async () => {
      order.push("persist");
      return {
        item_id: 101,
        transition_id: 302,
        action: "forgot",
        rating: "Again",
        answered_at: "2026-08-10T00:00:00Z",
        next_due_at: "2026-08-11T00:00:00Z",
        corrected_at: null,
      };
    });
    const streamExplanation = vi.fn((_request, handlers) => {
      order.push("help");
      handlers.onDone();
    });
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ streamExplanation });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.handleForgot();
      await flushPromises();
    });

    expect(order).toEqual(["persist", "help"]);
    expect(review.selectedAction).toBe("forgot");
    expect(review.showHelpPanel).toBe(true);
  });

  it("corrects an accepted success to Forgot before answer-revealing help", async () => {
    apiPost
      .mockResolvedValueOnce({
        item_id: 101,
        transition_id: 303,
        action: "remembered",
        rating: "Good",
        answered_at: "2026-08-10T00:00:00Z",
        next_due_at: "2026-08-13T00:00:00Z",
        corrected_at: null,
      })
      .mockResolvedValueOnce({
        item_id: 101,
        transition_id: 303,
        action: "forgot",
        rating: "Again",
        answered_at: "2026-08-10T00:00:00Z",
        next_due_at: "2026-08-11T00:00:00Z",
        corrected_at: "2026-08-10T00:00:05Z",
      });
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue();
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.handleAction("remembered");
      await flushPromises();
    });
    await act(async () => {
      await review.ensureForgotBeforeAnswerHelp();
      await flushPromises();
    });

    expect(apiPost).toHaveBeenLastCalledWith("/api/review/correct", {
      item_id: 101,
      transition_id: 303,
      action: "forgot",
    });
    expect(review.selectedAction).toBe("forgot");

    const acceptedRequestCount = apiPost.mock.calls.length;
    let accepted = true;
    await act(async () => {
      accepted = await review.handleAction("easy");
    });
    expect(accepted).toBe(false);
    expect(apiPost).toHaveBeenCalledTimes(acceptedRequestCount);
  });

  it("reports the accepted response with its semantic trigger", async () => {
    apiPost.mockResolvedValueOnce({
      item_id: 101,
      transition_id: 305,
      action: "forgot",
      rating: "Again",
      answered_at: "2026-08-10T00:00:00Z",
      next_due_at: "2026-08-11T00:00:00Z",
      corrected_at: null,
    });
    const onObservation = vi.fn();
    const onAnswerAccepted = vi.fn();
    const createSessionId = vi.fn(() => "review-session-1");
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({
        createSessionId,
        onAnswerAccepted,
        onObservation,
      });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.ensureForgotBeforeAnswerHelp("lookup");
    });

    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "response_recorded",
        action: "forgot",
        trigger: "lookup",
        reviewMode: "due",
        reviewSessionId: "review-session-1",
        outcomeAuthority: "schedule_transition",
        item: expect.objectContaining({
          id: "101",
          sourceId: "epub:book:1",
          sentenceText: "The quick fox jumps.",
        }),
      }),
    );
    expect(onAnswerAccepted).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "forgot",
        trigger: "lookup",
        reviewMode: "due",
        reviewSessionId: "review-session-1",
      }),
    );
  });

  it("reports help responses and the resulting item advance in order", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/review/queue")) {
        return {
          items: [
            {
              id: 101,
              sentence_index: 0,
              sentence_text: "The quick fox jumps.",
              highlighted_items: ["quick"],
              source_id: "epub:book:1",
              difficulty_type: "word",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              is_first_review: true,
            },
            {
              id: 102,
              sentence_index: 1,
              sentence_text: "The fox rests.",
              highlighted_items: [],
              source_id: "epub:book:1",
              difficulty_type: "meaning",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              is_first_review: true,
            },
          ],
        };
      }
      if (url === "/api/review/stats") {
        return { total_items: 2, due_items: 2, total_reviews: 0 };
      }
      throw new Error(`Unexpected apiGet ${url}`);
    });
    apiPost.mockResolvedValueOnce({
      item_id: 101,
      transition_id: 306,
      action: "forgot",
      rating: "Again",
      answered_at: "2026-08-10T00:00:00Z",
      next_due_at: "2026-08-11T00:00:00Z",
      corrected_at: null,
    });
    const onObservation = vi.fn();
    const streamExplanation = vi.fn((_request, handlers) => {
      handlers.onDone();
    });
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ onObservation, streamExplanation });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.handleForgot();
    });
    await act(async () => {
      await review.handleHelpResponse(false);
    });
    await act(async () => {
      await review.handleHelpResponse(true);
    });

    const observations = onObservation.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type !== "session_started");
    expect(observations.map((event) => event.type)).toEqual([
      "response_recorded",
      "help_requested",
      "help_responded",
      "help_responded",
      "item_advanced",
    ]);
    expect(observations[2]).toMatchObject({
      response: "still_unclear",
      helpStage: 1,
      advances: false,
    });
    expect(observations[3]).toMatchObject({
      response: "got_it",
      helpStage: 2,
      advances: true,
    });
    expect(observations[4]).toMatchObject({
      item: { id: "101" },
      toItemId: "102",
      reason: "help_got_it",
      queueCompleted: false,
    });

    await act(async () => {
      await review.handleForgot();
    });
    await act(async () => {
      await review.handleSkipHelp();
    });
    expect(onObservation.mock.calls.map(([event]) => event).slice(-2)).toEqual([
      expect.objectContaining({
        type: "help_skipped",
        helpStage: 1,
        reason: "continue",
      }),
      expect.objectContaining({
        type: "item_advanced",
        reason: "help_skipped",
      }),
    ]);
  });

  it("retains interrupted help and retries the uncompleted stage", async () => {
    const failure = { code: "usage.quota_exhausted" };
    const onHelpFailure = vi.fn();
    const streamExplanation = vi.fn((_request, handlers) => {
      handlers.onChunk("Stage one");
      handlers.onDone();
    });
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue({ streamExplanation, onHelpFailure });
      return null;
    }
    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.handleForgot();
    });
    streamExplanation.mockImplementationOnce((_request, handlers) => {
      handlers.onChunk("Useful partial");
      handlers.onError(failure);
      handlers.onDone();
    });
    await act(async () => {
      await review.handleHelpResponse(false);
    });
    expect(review.helpContent).toBe("Useful partial");
    expect(review.isLoadingHelp).toBe(false);
    expect(onHelpFailure).toHaveBeenCalledTimes(1);
    expect(onHelpFailure).toHaveBeenCalledWith(failure);
    await act(async () => {
      await review.handleHelpResponse(false);
    });
    expect(
      streamExplanation.mock.calls.map(([request]) => request.stage),
    ).toEqual([1, 2, 2]);
    expect(review.currentItem?.id).toBe(101);
  });

  it("reports context visibility only after the state changes", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/review/queue")) {
        return {
          items: [
            {
              id: 101,
              sentence_index: 0,
              sentence_text: "The quick fox jumps.",
              highlighted_items: ["quick"],
              source_id: "epub:book:1",
              difficulty_type: "word",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              is_first_review: true,
            },
          ],
        };
      }
      if (url === "/api/review/stats") {
        return { total_items: 1, due_items: 1, total_reviews: 0 };
      }
      if (url === "/api/review/context/101") {
        return {
          previous_sentence: "Before.",
          target_sentence: "The quick fox jumps.",
          next_sentence: "After.",
        };
      }
      throw new Error(`Unexpected apiGet ${url}`);
    });
    const onObservation = vi.fn();
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ onObservation });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.toggleContext();
    });
    await act(async () => {
      await review.toggleContext();
    });

    act(() => {
      review.recordAudioPlayed("sentence", "explicit");
    });

    const visibility = onObservation.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === "context_visibility_changed");
    expect(visibility).toEqual([
      expect.objectContaining({
        visible: true,
        item: expect.objectContaining({ id: "101" }),
      }),
      expect.objectContaining({
        visible: false,
        item: expect.objectContaining({ id: "101" }),
      }),
    ]);
    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "audio_played",
        target: "sentence",
        trigger: "explicit",
      }),
    );
  });

  it("bounds a stalled context read, ignores its late result, and lets the user retry", async () => {
    vi.useFakeTimers();
    let root: ReturnType<typeof create> | undefined;
    try {
      let resolveOld!: (value: unknown) => void;
      const originalGet = apiGet.getMockImplementation()!;
      const context = {
        target_sentence: "The quick fox jumps.",
        previous_sentence: "Before.",
      };
      let attempts = 0;
      apiGet.mockImplementation((url: string) => {
        if (url.includes("/context/")) {
          attempts += 1;
          return attempts === 1
            ? new Promise((resolve) => {
                resolveOld = resolve;
              })
            : Promise.resolve(context);
        }
        return originalGet(url);
      });
      let review!: ReturnType<typeof useReviewQueue>;
      function Harness() {
        review = useReviewQueue();
        return null;
      }
      await act(async () => {
        root = create(<Harness />);
        await flushPromises();
      });
      act(() => {
        void review.toggleContext();
        void review.toggleContext();
      });
      expect(attempts).toBe(1);
      expect(review.loadingContext).toBe(true);
      const signal = apiGet.mock.calls.find(([url]) =>
        url.includes("/context/"),
      )![1].signal;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(signal.aborted).toBe(true);
      expect(review.loadingContext).toBe(false);
      expect(review.contextError).toBe(true);
      expect(review.showContext).toBe(false);
      await act(async () => {
        resolveOld({ target_sentence: "Late old result" });
        await flushPromises();
      });
      expect(review.contextData).toBeNull();
      await act(async () => {
        await review.toggleContext();
      });
      expect(review.contextError).toBe(false);
      expect(review.contextData).toEqual(context);
      expect(review.showContext).toBe(true);
      await act(async () => {
        await review.toggleContext();
      });
      await act(async () => {
        await review.toggleContext();
      });
      expect(attempts).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      if (root) act(() => root!.unmount());
      vi.useRealTimers();
    }
  });

  it.each(["advance", "refresh", "unmount"])(
    "cancels context on %s without publishing stale content or an error",
    async (change) => {
      const originalGet = apiGet.getMockImplementation()!;
      let resolveOld!: (value: unknown) => void;
      apiGet.mockImplementation(async (url: string) => {
        if (url.includes("/context/"))
          return new Promise((resolve) => {
            resolveOld = resolve;
          });
        const data = await originalGet(url);
        if (url.startsWith("/api/review/queue"))
          data.items.push({ ...data.items[0], id: 102 });
        return data;
      });
      const onObservation = vi.fn();
      let review!: ReturnType<typeof useReviewQueue>;
      function Harness() {
        review = useReviewQueue({ onObservation });
        return null;
      }
      let root!: ReturnType<typeof create>;
      await act(async () => {
        root = create(<Harness />);
        await flushPromises();
      });
      act(() => {
        void review.toggleContext();
      });
      const signal = apiGet.mock.calls.find(([url]) =>
        url.includes("/context/"),
      )![1].signal;
      await act(async () => {
        if (change === "advance") await review.handleAnswer("remembered");
        else if (change === "refresh") await review.refreshQueue();
        else root.unmount();
      });
      expect(signal.aborted).toBe(true);
      await act(async () => {
        resolveOld({ target_sentence: "Obsolete" });
        await flushPromises();
      });
      expect(review.contextData).toBeNull();
      expect(review.contextError).toBe(false);
      expect(
        onObservation.mock.calls.some(
          ([event]) => event.type === "context_visibility_changed",
        ),
      ).toBe(false);
      if (change !== "unmount") act(() => root.unmount());
    },
  );

  it("keeps context failure retryable without recording an answer", async () => {
    const originalGet = apiGet.getMockImplementation()!;
    let fail = true;
    apiGet.mockImplementation(async (url: string) => {
      if (!url.includes("/context/")) return originalGet(url);
      if (fail) throw new Error("private backend details");
      return {
        target_sentence: "The quick fox jumps.",
        next_sentence: "After.",
      };
    });
    let review!: ReturnType<typeof useReviewQueue>;
    function Harness() {
      review = useReviewQueue();
      return null;
    }
    let root!: ReturnType<typeof create>;
    await act(async () => {
      root = create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.toggleContext();
    });
    expect(review.contextError).toBe(true);
    expect(review.loadingContext).toBe(false);
    fail = false;
    await act(async () => {
      await review.toggleContext();
    });
    expect(review.showContext).toBe(true);
    expect(review.contextError).toBe(false);
    expect(apiPost).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("records a route exit once", async () => {
    const onObservation = vi.fn();
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ onObservation });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    onObservation.mockClear();

    act(() => {
      review.recordSessionExit();
      review.recordSessionExit();
    });

    expect(onObservation).toHaveBeenCalledOnce();
    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "session_exited",
        reviewMode: "due",
        reviewedItemCount: 0,
        reason: "route_exit",
      }),
    );
  });

  it("records a route exit when the review surface unmounts", async () => {
    const onObservation = vi.fn();
    let renderer!: ReturnType<typeof create>;

    function Harness() {
      useReviewQueue({ onObservation });
      return null;
    }

    await act(async () => {
      renderer = create(<Harness />);
      await flushPromises();
    });
    onObservation.mockClear();

    act(() => renderer.unmount());

    expect(onObservation).toHaveBeenCalledOnce();
    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "session_exited",
        reason: "route_exit",
      }),
    );
  });

  it("records random responses without claiming a schedule transition", async () => {
    apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/review/random")) {
        return {
          items: [
            {
              id: 201,
              sentence_index: 0,
              sentence_text: "A random review sentence.",
              highlighted_items: [],
              source_id: "epub:book:2",
              difficulty_type: "meaning",
              due_at: "2026-08-10T00:00:00Z",
              enrolled_at: "2026-08-09T00:00:00Z",
              is_first_review: false,
            },
          ],
        };
      }
      if (url === "/api/review/stats") {
        return { total_items: 1, due_items: 0, total_reviews: 10 };
      }
      throw new Error(`Unexpected apiGet ${url}`);
    });
    const onObservation = vi.fn();
    let review!: ReturnType<typeof useReviewQueue>;

    function Harness() {
      review = useReviewQueue({ randomMode: true, onObservation });
      return null;
    }

    await act(async () => {
      create(<Harness />);
      await flushPromises();
    });
    await act(async () => {
      await review.handleAnswer("remembered");
    });

    expect(review.queue).toEqual([]);
    expect(apiPost).not.toHaveBeenCalled();
    const responseObservation = onObservation.mock.calls
      .map(([event]) => event)
      .find((event) => event.type === "response_recorded");
    expect(responseObservation).toMatchObject({
      reviewMode: "random",
      action: "remembered",
      outcomeAuthority: "session_state",
    });
    expect(responseObservation).not.toHaveProperty("result");
    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "item_advanced",
        queueCompleted: true,
      }),
    );
    expect(onObservation).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "session_completed",
        reviewedItemCount: 1,
      }),
    );
  });
});
