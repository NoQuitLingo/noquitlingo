import { expect, it, vi } from "vitest";
import { createDesktopClientCacheStorage } from "./desktopClientCacheStorage";

type Bridge = Parameters<typeof createDesktopClientCacheStorage>[0];
function fixture() {
  const bridge: Bridge = {
    read: vi
      .fn<Bridge["read"]>()
      .mockResolvedValue({ entry: null, generation: 3 }),
    commit: vi.fn<Bridge["commit"]>(),
    invalidate: vi.fn<Bridge["invalidate"]>().mockResolvedValue(undefined),
    usage: vi.fn<Bridge["usage"]>(),
    subscribe: vi.fn<Bridge["subscribe"]>().mockReturnValue(() => {}),
  };
  return { bridge, storage: createDesktopClientCacheStorage(bridge) };
}

it("sends only pagination reservation options across Electron IPC, never AbortSignal", async () => {
  const { bridge, storage } = fixture();
  const signal = new AbortController().signal;
  await storage.read("scope", "key", 100, undefined, signal);
  expect(bridge.read).toHaveBeenLastCalledWith("scope", "key", undefined);
  await storage.read(
    "scope",
    "key",
    100,
    { reservePageRevision: true },
    signal,
  );
  expect(bridge.read).toHaveBeenLastCalledWith("scope", "key", {
    reservePageRevision: true,
  });
});

it.each(["refresh", "repair"] as const)(
  "preserves %s intent across IPC",
  async (mode) => {
    const { bridge, storage } = fixture();
    await storage.invalidate("scope", ["navigation"], undefined, mode);
    expect(bridge.invalidate).toHaveBeenCalledWith(
      "scope",
      ["navigation"],
      undefined,
      mode,
    );
  },
);
