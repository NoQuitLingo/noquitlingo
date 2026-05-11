import { beforeEach, describe, expect, test, vi } from "vitest";

describe("notificationService", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  test("stays importable when expo-notifications is unavailable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.doMock("expo-device", () => ({ isDevice: true }));
    vi.doMock("expo-notifications", () => {
      throw new Error("expo-notifications unavailable");
    });

    const { notificationService } = await import("./NotificationService");

    await expect(notificationService.isSupported()).resolves.toBe(false);
  });
});
