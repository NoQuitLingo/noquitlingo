import { beforeEach, describe, expect, it } from "vitest";

import {
  dismissActiveNativeNotice,
  getActiveNativeNotice,
  resetNativeNoticesForTests,
  showNativeNotice,
  subscribeToNativeNotices,
} from "./nativeNotice";

describe("nativeNotice", () => {
  beforeEach(() => {
    resetNativeNoticesForTests();
  });

  it("queues notices and advances after dismissal", () => {
    showNativeNotice({ message: "Saved", tone: "success" });
    showNativeNotice({ message: "Transcription queued", tone: "info" });

    expect(getActiveNativeNotice()).toMatchObject({
      message: "Saved",
      tone: "success",
    });

    dismissActiveNativeNotice();
    expect(getActiveNativeNotice()).toMatchObject({
      message: "Transcription queued",
      tone: "info",
    });
  });

  it("keeps actions indefinite by default while allowing an explicit timeout", () => {
    const action = { label: "Sign in", onPress: () => {} };
    showNativeNotice({ message: "Sign in", action });
    showNativeNotice({ message: "Session expired", action, durationMs: 8000 });

    expect(getActiveNativeNotice()?.durationMs).toBe(0);
    dismissActiveNativeNotice();
    expect(getActiveNativeNotice()?.durationMs).toBe(8000);
  });

  it("deduplicates pending notices by key", () => {
    showNativeNotice({ message: "Saved", dedupeKey: "save" });
    showNativeNotice({ message: "Saved again", dedupeKey: "save" });

    dismissActiveNativeNotice();
    expect(getActiveNativeNotice()).toBeNull();
  });

  it("notifies subscribers when the active notice changes", () => {
    let notifications = 0;
    const unsubscribe = subscribeToNativeNotices(() => {
      notifications += 1;
    });

    showNativeNotice({ message: "Saved" });
    dismissActiveNativeNotice();
    unsubscribe();

    expect(notifications).toBe(2);
  });
});
