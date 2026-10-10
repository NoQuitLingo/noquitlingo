// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientReadCache } from "@lumoralingo/shared/client-cache";

const platform = vi.hoisted(() => ({ desktop: false }));
vi.mock("../utils/desktopBridge", async (original) => ({
  ...(await original<typeof import("../utils/desktopBridge")>()),
  isDesktopRuntime: () => platform.desktop,
}));
vi.mock("@lumoralingo/shared/local-data", async (original) => {
  const actual =
    await original<typeof import("@lumoralingo/shared/local-data")>();
  return {
    ...actual,
    // This test owns startup composition, not browser lifecycle events.
    bindLocalDataLifecycle: () => () => undefined,
    registerNavigationPreparation: vi.fn(actual.registerNavigationPreparation),
  };
});

let cache: ClientReadCache | undefined;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(async () => {
  if (cache) {
    const { getLocalDataRuntime } =
      await import("@lumoralingo/shared/local-data");
    getLocalDataRuntime(cache)?.dispose();
    cache.dispose();
    cache = undefined;
  }
});

it.each([false, true])(
  "prepares the same Continue variant consumed by Home (desktop=%s)",
  async (desktop) => {
    platform.desktop = desktop;
    const { getWebClientCache } = await import("./webClientCache");
    const { registerNavigationPreparation, getLocalDataRuntime } =
      await import("@lumoralingo/shared/local-data");
    cache = getWebClientCache();

    const registration = vi.mocked(registerNavigationPreparation);
    expect(registration).toHaveBeenCalledTimes(1);
    expect(registration.mock.calls[0][0]).toBe(getLocalDataRuntime(cache));
    // Omitted means browser-only; Desktop Home explicitly consumes true.
    expect(registration.mock.calls[0][3] ?? false).toBe(desktop);
  },
);
