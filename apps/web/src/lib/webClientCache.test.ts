// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientReadCache } from "@noquitlingo/shared/client-cache";

const platform = vi.hoisted(() => ({ desktop: false }));
vi.mock("../utils/desktopBridge", async (original) => ({
  ...(await original<typeof import("../utils/desktopBridge")>()),
  isDesktopRuntime: () => platform.desktop,
}));
vi.mock("@noquitlingo/shared/local-data", async (original) => {
  const actual =
    await original<typeof import("@noquitlingo/shared/local-data")>();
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
      await import("@noquitlingo/shared/local-data");
    getLocalDataRuntime(cache)?.dispose();
    cache.dispose();
    cache = undefined;
  }
  vi.unstubAllGlobals();
});

it("binds the native transcriber only to admitted owners and withdraws it on sign-out", async () => {
  platform.desktop = true;
  const setOwner = vi.fn(async () => {});
  const comicOwner = vi.fn(async () => {});
  vi.stubGlobal("noQuitLingoDesktop", {
    podcastTranscription: { setOwner },
    comicOcr: { setOwner: comicOwner },
  });
  const { getWebClientCache } = await import("./webClientCache");
  cache = getWebClientCache();
  expect(setOwner).not.toHaveBeenCalled();
  const scope = JSON.stringify(["https://desktop.test", "account"]);
  cache.setScope(scope);
  cache.setScope(null);
  expect(setOwner.mock.calls).toEqual([[scope], [null]]);
  expect(comicOwner.mock.calls).toEqual([[scope], [null]]);
});

it("restores a Desktop checkpoint conflict as a local-data error without publishing a commit", async () => {
  platform.desktop = true;
  vi.stubGlobal("noQuitLingoDesktop", {
    localData: {
      admit: async () => 1,
      apply: async () => ({ status: "conflict" }),
    },
  });
  const { getWebClientCache } = await import("./webClientCache");
  const { getLocalDataRuntime, LocalDataError } =
    await import("@noquitlingo/shared/local-data");
  cache = getWebClientCache();
  const runtime = getLocalDataRuntime(cache)!;
  runtime.setAvailable(false);
  runtime.setScope(JSON.stringify(["https://desktop.test", "account"]));
  const context = await runtime.context();
  const changed = vi.fn();
  runtime.subscribe(changed);
  const commit = context.commit({
    origin: "remote",
    ifCheckpoint: { id: "subscriptions", snapshot: "old" },
  });
  await expect(commit).rejects.toBeInstanceOf(LocalDataError);
  await expect(commit).rejects.toMatchObject({ code: "conflict" });
  expect(changed).not.toHaveBeenCalled();
});

it.each([false, true])(
  "prepares the same Continue variant consumed by Home (desktop=%s)",
  async (desktop) => {
    platform.desktop = desktop;
    const { getWebClientCache } = await import("./webClientCache");
    const { registerNavigationPreparation, getLocalDataRuntime } =
      await import("@noquitlingo/shared/local-data");
    cache = getWebClientCache();

    const registration = vi.mocked(registerNavigationPreparation);
    expect(registration).toHaveBeenCalledTimes(1);
    expect(registration.mock.calls[0][0]).toBe(getLocalDataRuntime(cache));
    // Omitted means browser-only; Desktop Home explicitly consumes true.
    expect(registration.mock.calls[0][3] ?? false).toBe(desktop);
  },
);
