import { act, cleanup, renderHook } from "@testing-library/react-native/pure";
import { AppState, type AppStateStatus } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePdfReadingActivity } from "./usePdfReadingActivity";

const mocks = vi.hoisted(() => ({ focused: true, postActivity: vi.fn() }));
vi.mock("expo-router", () => ({ useIsFocused: () => mocks.focused }));
vi.mock("@lumoralingo/api", () => ({
  contentProgressApi: { postActivity: mocks.postActivity },
  runWithRequestDeadline: (work: (signal: AbortSignal) => Promise<unknown>) =>
    work(new AbortController().signal),
}));
vi.mock("@lumoralingo/shared", async () => ({
  ...(await import("../../../../../packages/shared/src/utils/visualReadingState")),
  ...(await import("../../../../../packages/shared/src/utils/contentActivityBuffer")),
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
}));

const current = () => true;
const options = {
  sourceId: "pdf:fixture:0",
  enabled: true,
  isCurrent: current,
};
let appStateListener: (state: AppStateStatus) => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-14T12:00:00Z"));
  mocks.focused = true;
  mocks.postActivity.mockReset().mockResolvedValue({ status: "ok" });
  AppState.currentState = "active";
  vi.spyOn(AppState, "addEventListener").mockImplementation(
    (_event, listener) => {
      appStateListener = listener;
      return { remove: vi.fn() };
    },
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("native PDF activity focus", () => {
  it("uses Expo Router focus, flushes on blur and never counts an unfocused screen", async () => {
    const { rerender } = renderHook(() => usePdfReadingActivity(options));
    await advance(5_000);
    mocks.focused = false;
    rerender(undefined);
    await advance(60_000);
    expect(mocks.postActivity).toHaveBeenCalledTimes(1);
    expect(mocks.postActivity.mock.calls[0][0]).toMatchObject({
      source_type: "pdf",
      source_id: "pdf:fixture:0",
      active_seconds_delta: 5,
      update_resume: false,
    });
    expect(mocks.postActivity.mock.calls[0][0]).not.toHaveProperty("anchor");
    mocks.focused = true;
    rerender(undefined);
    await advance(30_000);
    expect(mocks.postActivity.mock.calls[1][0].active_seconds_delta).toBe(30);
  });

  it("flushes once on background and excludes background time", async () => {
    const { unmount } = renderHook(() => usePdfReadingActivity(options));
    await advance(7_000);
    act(() => {
      AppState.currentState = "background";
      appStateListener("background");
    });
    await advance(60_000);
    unmount();
    expect(mocks.postActivity).toHaveBeenCalledTimes(1);
    expect(mocks.postActivity.mock.calls[0][0].active_seconds_delta).toBe(7);
  });

  it("does not start activity before a page renders", async () => {
    renderHook(() => usePdfReadingActivity({ ...options, enabled: false }));
    await advance(60_000);
    expect(mocks.postActivity).not.toHaveBeenCalled();
  });
});
