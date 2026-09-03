import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  confirmNativeDialog,
  dismissActiveNativeDialog,
  getActiveNativeDialog,
  resetNativeDialogsForTests,
  showNativeAlert,
  subscribeToNativeDialogs,
} from "./nativeDialog";

describe("nativeDialog", () => {
  beforeEach(() => {
    resetNativeDialogsForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("queues dialogs and resolves them in presentation order", async () => {
    vi.useFakeTimers();
    const first = confirmNativeDialog({
      title: "Delete download?",
      message: "This cannot be undone.",
      confirmLabel: "Delete",
      role: "destructive",
    });
    const second = showNativeAlert({
      title: "Unable to save",
      message: "Try again later.",
    });

    expect(getActiveNativeDialog()).toMatchObject({
      kind: "confirm",
      title: "Delete download?",
      confirmLabel: "Delete",
      role: "destructive",
    });

    dismissActiveNativeDialog(true);
    await expect(first).resolves.toBe(true);
    expect(getActiveNativeDialog()).toBeNull();

    await vi.runOnlyPendingTimersAsync();
    expect(getActiveNativeDialog()).toMatchObject({
      kind: "alert",
      title: "Unable to save",
    });
    expect(getActiveNativeDialog()?.confirmLabel).toBeUndefined();

    dismissActiveNativeDialog(false);
    await expect(second).resolves.toBeUndefined();
    expect(getActiveNativeDialog()).toBeNull();
  });

  it("keeps the presentation gap when the next dialog is queued after awaiting", async () => {
    vi.useFakeTimers();
    const first = confirmNativeDialog({ title: "First dialog" });

    dismissActiveNativeDialog(true);
    await expect(first).resolves.toBe(true);
    const second = showNativeAlert({ title: "Second dialog" });

    expect(getActiveNativeDialog()).toBeNull();
    await vi.runOnlyPendingTimersAsync();
    expect(getActiveNativeDialog()?.title).toBe("Second dialog");

    dismissActiveNativeDialog(false);
    await expect(second).resolves.toBeUndefined();
  });

  it("deduplicates pending requests by key", async () => {
    const first = showNativeAlert({
      title: "Network unavailable",
      dedupeKey: "network-unavailable",
    });
    const duplicate = showNativeAlert({
      title: "This copy should not be queued",
      dedupeKey: "network-unavailable",
    });

    expect(getActiveNativeDialog()?.title).toBe("Network unavailable");
    dismissActiveNativeDialog(false);

    await expect(first).resolves.toBeUndefined();
    await expect(duplicate).resolves.toBeUndefined();
    expect(getActiveNativeDialog()).toBeNull();
  });

  it("removes an aborted request without presenting it", async () => {
    const controller = new AbortController();
    const request = confirmNativeDialog({
      title: "Obsolete request",
      signal: controller.signal,
    });

    controller.abort();

    await expect(request).resolves.toBe(false);
    expect(getActiveNativeDialog()).toBeNull();
  });

  it("notifies subscribers when the active request changes", () => {
    let notifications = 0;
    const unsubscribe = subscribeToNativeDialogs(() => {
      notifications += 1;
    });

    void showNativeAlert({ title: "First" });
    dismissActiveNativeDialog(false);
    unsubscribe();

    expect(notifications).toBe(2);
  });
});
