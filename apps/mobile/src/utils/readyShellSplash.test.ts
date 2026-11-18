import { beforeEach, describe, expect, it, vi } from "vitest";
const mark = vi.hoisted(() => vi.fn());
vi.mock("../features/diagnostics/startupTimeline", () => ({
  markStartupPhase: mark,
}));
import { createReadyShellSplashHandoff } from "./readyShellSplash";
beforeEach(() => vi.clearAllMocks());

describe("ready shell splash handoff", () => {
  it("waits for the shell layout callback, not resource completion, and hides once", async () => {
    let finish!: () => void;
    const hide = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const onLayout = createReadyShellSplashHandoff(hide, vi.fn());
    expect(hide).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
    onLayout();
    onLayout();
    expect(hide).toHaveBeenCalledTimes(1);
    expect(mark.mock.calls.flat()).toEqual([
      "shell-layout",
      "splash-hide-request",
    ]);
    finish();
    await Promise.resolve();
    onLayout();
    expect(mark.mock.calls.flat()).toEqual([
      "shell-layout",
      "splash-hide-request",
      "splash-hide-resolved",
    ]);
    expect(hide).toHaveBeenCalledTimes(1);
  });
  it("routes native failure through the existing feedback owner without retrying", async () => {
    const error = new Error("native failure");
    const onFailure = vi.fn();
    const hide = vi.fn(async () => {
      throw error;
    });
    const onLayout = createReadyShellSplashHandoff(hide, onFailure);
    onLayout();
    await Promise.resolve();
    onLayout();
    expect(onFailure).toHaveBeenCalledWith(error);
    expect(hide).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalledWith("splash-hide-resolved");
  });
});
