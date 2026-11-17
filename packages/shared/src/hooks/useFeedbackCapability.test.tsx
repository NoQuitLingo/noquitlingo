// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  authService,
  feedbackApi,
  type FeedbackCapability,
} from "@lumoralingo/api";
import { useFeedbackCapability } from "./useFeedbackCapability";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("discards a retired response and offers retry rather than remaining in a loading state", async () => {
  const enabled: FeedbackCapability = {
    enabled: true,
    max_message_chars: 5000,
    max_screenshots: 3,
    max_screenshot_bytes: 5 * 1024 * 1024,
    retention_days: 30,
  };
  let epoch = 1;
  vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
    const captured = epoch;
    return () => captured === epoch;
  });
  let resolve!: (value: FeedbackCapability) => void;
  vi.spyOn(feedbackApi, "capability")
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValue(enabled);
  const view = renderHook(() => useFeedbackCapability("same-owner"));
  epoch++;
  await act(async () => {
    resolve(enabled);
  });
  await waitFor(() => expect(view.result.current.error).toBe(true));
  expect(view.result.current.data).toBeNull();
  act(() => view.result.current.reload());
  await waitFor(() => expect(view.result.current.data?.enabled).toBe(true));
  expect(view.result.current.error).toBe(false);
});
