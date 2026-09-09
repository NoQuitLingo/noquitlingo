import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppState, type AppStateStatus } from "react-native";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { useAuthStore } from "@lumoralingo/store";
import { startMobileQueryLifecycle } from "./queryLifecycle";

const network = vi.hoisted(() => ({
  get: vi.fn(),
  listen: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("expo-network", () => ({
  getNetworkStateAsync: network.get,
  addNetworkStateListener: network.listen,
}));
let emitApp: (state: AppStateStatus) => void;
let emitNetwork: (state: {
  isConnected: boolean;
  isInternetReachable?: boolean;
}) => void;
let stop: (() => void) | undefined;
let restoreRefresh: () => Promise<void>;
const refresh = vi.fn(async () => undefined);
const settle = async () => {
  await vi.dynamicImportSettled();
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  restoreRefresh = useAuthStore.getState().refreshUser;
  useAuthStore.setState({
    isInitialized: true,
    displayUntil: 2_000_000,
    refreshUser: refresh,
  });
  network.get.mockResolvedValue({ isConnected: true });
  network.listen.mockImplementation((listener) => {
    emitNetwork = listener;
    return { remove: network.remove };
  });
  vi.spyOn(AppState, "addEventListener").mockImplementation(
    (_event, listener) => {
      emitApp = listener;
      return { remove: vi.fn() };
    },
  );
});
afterEach(() => {
  stop?.();
  useAuthStore.setState({ refreshUser: restoreRefresh });
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("mobile query lifecycle", () => {
  it("throttles foreground verification without suppressing lease expiry checks", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    emitApp("background");
    expect(focusManager.isFocused()).toBe(false);
    emitApp("active");
    emitApp("active");
    expect(refresh).toHaveBeenCalledTimes(1);
    useAuthStore.setState({ displayUntil: Date.now() - 1 });
    emitApp("active");
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("treats a connected local network as usable even without public Internet validation", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    emitNetwork({ isConnected: false });
    expect(onlineManager.isOnline()).toBe(false);
    emitNetwork({ isConnected: true, isInternetReachable: false });
    expect(onlineManager.isOnline()).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not replace a new connectivity event with the older initial read", async () => {
    let resolve!: (value: { isConnected: boolean }) => void;
    network.get.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    stop = startMobileQueryLifecycle();
    await settle();
    emitNetwork({ isConnected: false });
    resolve({ isConnected: true });
    await settle();
    expect(onlineManager.isOnline()).toBe(false);
  });

  it("removes subscriptions and ignores late native events after teardown", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    stop();
    stop = undefined;
    expect(network.remove).toHaveBeenCalledTimes(1);
    emitNetwork({ isConnected: false });
    expect(onlineManager.isOnline()).toBe(true);
  });
});
