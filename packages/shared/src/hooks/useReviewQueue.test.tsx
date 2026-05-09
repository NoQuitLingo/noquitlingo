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
              sentence_text: "The quick fox jumps.",
              highlighted_items: ["quick"],
              source_id: "epub:book:1",
              difficulty_type: "word",
              repetition: 0,
              interval_days: 0,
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
});
