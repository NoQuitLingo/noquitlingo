import * as React from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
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
    getContext: (itemId: number) => apiGet(`/api/review/context/${itemId}`),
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

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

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

  it("keeps the answered card visible and corrects the same transition", async () => {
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

    expect(review.currentItem.id).toBe(101);
    expect(review.selectedAction).toBe("remembered");
    expect(apiPost).toHaveBeenLastCalledWith("/api/review/complete", {
      item_id: 101,
      action: "remembered",
    });

    await act(async () => {
      await review.handleAction("easy");
    });

    expect(review.currentItem.id).toBe(101);
    expect(review.selectedAction).toBe("easy");
    expect(apiPost).toHaveBeenLastCalledWith("/api/review/correct", {
      item_id: 101,
      transition_id: 301,
      action: "easy",
    });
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
});
