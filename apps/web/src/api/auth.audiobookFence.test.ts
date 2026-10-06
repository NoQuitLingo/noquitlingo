import { afterEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import { createCacheScope } from "@lumoralingo/shared/client-cache";

// Routing/fencing unit: the browser data composition is covered separately.
vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@lumoralingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  return { getWebClientCache: () => cache };
});

const mocks = vi.hoisted(() => ({
  signalRevocation: vi.fn(),
  retireAudio: vi.fn(),
}));

vi.mock("../services/audiobookOwnerFence", () => ({
  signalAudiobookOwnerRevocation: mocks.signalRevocation,
}));

vi.mock("../services/WebAudioOwnership", () => ({
  retireActiveWebAudioOwner: mocks.retireAudio,
}));

import { activateAccountById } from "./auth";

afterEach(() => {
  vi.restoreAllMocks();
  authService.setSessionScope(null);
});

describe("auth audiobook owner fencing", () => {
  it("withdraws the previous owner before publishing the replacement scope", () => {
    const values = new Map<string, string>([
      [
        "auth_account_registry_v1",
        JSON.stringify({
          version: 1,
          activeAccountId: "acct-a",
          migratedLegacy: true,
          accounts: [
            {
              id: "acct-a",
              email: "a@test.com",
              backendBaseUrl: "https://same.test",
              status: "active",
              createdAt: "2026-09-18T00:00:00.000Z",
              lastUsedAt: "2026-09-18T00:00:00.000Z",
            },
            {
              id: "acct-b",
              email: "b@test.com",
              backendBaseUrl: "https://same.test",
              status: "active",
              createdAt: "2026-09-18T00:00:00.000Z",
              lastUsedAt: "2026-09-18T00:00:00.000Z",
            },
          ],
          tokensByAccountId: {},
        }),
      ],
    ]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const previousScope = createCacheScope("https://same.test", "acct-a");
    authService.setSessionScope(previousScope);
    mocks.signalRevocation.mockClear();
    mocks.retireAudio.mockClear();
    const setScope = vi.spyOn(authService, "setSessionScope");

    activateAccountById("acct-b", storage);

    expect(mocks.signalRevocation).toHaveBeenCalledWith(previousScope);
    expect(mocks.retireAudio).toHaveBeenCalled();
    expect(mocks.signalRevocation.mock.invocationCallOrder[0]).toBeLessThan(
      setScope.mock.invocationCallOrder[0],
    );
  });
});
