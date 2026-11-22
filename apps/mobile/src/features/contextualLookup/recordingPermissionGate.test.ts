import { describe, expect, it, vi } from "vitest";

import { RecordingPermissionGate } from "./recordingPermissionGate";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
};

describe("RecordingPermissionGate", () => {
  it("does not reopen the system prompt when permission is already granted", async () => {
    const requestPermission = vi.fn();
    const gate = new RecordingPermissionGate({
      getAppState: () => "active",
      getPermission: async () => ({ granted: true, status: "granted" }),
      requestPermission,
      waitForActive: vi.fn(),
    });

    await gate.prepare();

    expect(requestPermission).not.toHaveBeenCalled();
    expect(gate.shouldCancelForAppState("background")).toBe(true);
  });

  it("ignores the Android permission activity until the app is active again", async () => {
    let appState = "background";
    const permission = deferred<{ granted: boolean; status: string }>();
    const active = deferred<void>();
    const gate = new RecordingPermissionGate({
      getAppState: () => appState,
      getPermission: async () => ({ granted: false, status: "undetermined" }),
      requestPermission: () => permission.promise,
      waitForActive: () => active.promise,
    });

    const preparing = gate.prepare();
    await vi.waitFor(() => {
      expect(gate.shouldCancelForAppState("background")).toBe(false);
    });
    permission.resolve({ granted: true, status: "granted" });
    await Promise.resolve();
    expect(gate.shouldCancelForAppState("background")).toBe(false);

    appState = "active";
    active.resolve();
    await preparing;

    expect(gate.shouldCancelForAppState("background")).toBe(true);
  });

  it("does not prompt when the live request is retired during the OS permission check", async () => {
    const existing = deferred<{ granted: boolean; status: string }>();
    const requestPermission = vi.fn();
    const gate = new RecordingPermissionGate({
      getAppState: () => "active",
      getPermission: () => existing.promise,
      requestPermission,
      waitForActive: vi.fn(),
    });

    let active = true;
    const preparing = gate.prepare(() => active);
    active = false;
    existing.resolve({ granted: false, status: "undetermined" });

    await expect(preparing).rejects.toMatchObject({ code: "cancelled" });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("returns a stable permission error after denial", async () => {
    const gate = new RecordingPermissionGate({
      getAppState: () => "active",
      getPermission: async () => ({ granted: false, status: "undetermined" }),
      requestPermission: async () => ({ granted: false, status: "denied" }),
      waitForActive: vi.fn(),
    });

    await expect(gate.prepare()).rejects.toMatchObject({
      code: "permission_denied",
    });
  });
});
