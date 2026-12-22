import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppState, type AppStateStatus } from "react-native";
import {
  QueryClient,
  QueryObserver,
  focusManager,
  onlineManager,
} from "@tanstack/react-query";
import { useAuthStore } from "@noquitlingo/store";
import {
  mobileWifiSignal,
  refreshMobileQueryConnectivity,
  startMobileQueryLifecycle,
  subscribeMobileWifiRecovery,
} from "./queryLifecycle";

const network = vi.hoisted(() => ({
  get: vi.fn(),
  listen: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("expo-network", () => ({
  NetworkStateType: { WIFI: "WIFI" },
  getNetworkStateAsync: network.get,
  addNetworkStateListener: network.listen,
}));
let emitApp: (state: AppStateStatus) => void;
let emitNetwork: (state: {
  type?: string;
  isConnected: boolean;
  isInternetReachable?: boolean;
  isExpensive?: boolean;
  isConstrained?: boolean;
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
    isLoading: false,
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
  it("requires confirmed Wi-Fi and aborts speculation on handover", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    expect(mobileWifiSignal()).toBeUndefined();
    emitNetwork({ isConnected: true, type: "WIFI" });
    const signal = mobileWifiSignal();
    expect(signal?.aborted).toBe(false);
    emitNetwork({ isConnected: true, type: "CELLULAR" });
    expect(signal?.aborted).toBe(true);
    expect(mobileWifiSignal()).toBeUndefined();
  });
  it("revokes speculation on costly Wi-Fi without pausing user reads", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    const wifi = { isConnected: true, type: "WIFI" };
    emitNetwork(wifi);
    const signal = mobileWifiSignal();
    emitNetwork({ ...wifi, isExpensive: true });
    expect(signal?.aborted).toBe(true);
    emitNetwork({ ...wifi, isConstrained: true });
    expect(mobileWifiSignal()).toBeUndefined();
    expect(onlineManager.isOnline()).toBe(true);
  });

  it("reports Wi-Fi recovery only when the online boolean misses the edge", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    const recovered = vi.fn();
    const unsubscribe = subscribeMobileWifiRecovery(recovered);
    try {
      const wifi = { isConnected: true, type: "WIFI" };
      emitNetwork({ isConnected: false });
      emitNetwork(wifi);
      expect(recovered).not.toHaveBeenCalled();
      emitNetwork({ isConnected: true, type: "UNKNOWN" });
      emitNetwork(wifi);
      emitNetwork(wifi);
      expect(recovered).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("leaves the first user publication to a sign-in already in progress", async () => {
    useAuthStore.setState({ isLoading: true });
    stop = startMobileQueryLifecycle();
    await settle();

    emitApp("active");
    expect(refresh).not.toHaveBeenCalled();

    useAuthStore.setState({ isLoading: false });
    emitApp("active");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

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

  it("rechecks connectivity on foreground after a missed native reconnect event", async () => {
    network.get.mockResolvedValueOnce({ isConnected: false });
    stop = startMobileQueryLifecycle();
    await settle();
    expect(onlineManager.isOnline()).toBe(false);

    emitApp("background");
    network.get.mockResolvedValue({ isConnected: true });
    emitApp("active");
    await settle();

    expect(network.get).toHaveBeenCalledTimes(2);
    expect(onlineManager.isOnline()).toBe(true);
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

  it("repairs stale offline state on explicit Retry without forcing a disconnected device online", async () => {
    network.get.mockResolvedValue({ isConnected: false });
    stop = startMobileQueryLifecycle();
    await settle();
    refreshMobileQueryConnectivity();
    await settle();
    expect(onlineManager.isOnline()).toBe(false);

    network.get.mockResolvedValue({
      isConnected: true,
      isInternetReachable: false,
    });
    refreshMobileQueryConnectivity();
    await settle();
    expect(onlineManager.isOnline()).toBe(true);
    expect(network.listen).toHaveBeenCalledTimes(1);
  });

  it("resumes all paused live queries when foreground repairs the network snapshot", async () => {
    network.get.mockResolvedValueOnce({ isConnected: false });
    stop = startMobileQueryLifecycle();
    await settle();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.mount();
    const fetch = vi.fn(async () => ["loaded"]);
    const observers = [
      "podcast-trending",
      "podcast-favorites",
      "podcast-resume",
    ].map(
      (key) => new QueryObserver(client, { queryKey: [key], queryFn: fetch }),
    );
    const unsubscribe = observers.map((observer) =>
      observer.subscribe(() => undefined),
    );
    try {
      expect(fetch).not.toHaveBeenCalled();
      expect(
        observers.every((observer) => observer.getCurrentResult().isPaused),
      ).toBe(true);
      emitApp("active");
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
      expect(
        observers.every((observer) => observer.getCurrentResult().isSuccess),
      ).toBe(true);
    } finally {
      unsubscribe.forEach((stopObserving) => stopObserving());
      client.unmount();
      client.clear();
    }
  });

  it("fences foreground reads behind newer reads and native events", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    let finishFirst!: (value: { isConnected: boolean }) => void;
    let finishSecond!: (value: { isConnected: boolean }) => void;
    network.get
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishSecond = resolve;
          }),
      );
    emitApp("active");
    refreshMobileQueryConnectivity();
    finishSecond({ isConnected: true });
    await settle();
    finishFirst({ isConnected: false });
    await settle();
    expect(onlineManager.isOnline()).toBe(true);

    network.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    emitApp("active");
    emitNetwork({ isConnected: false });
    finishFirst({ isConnected: true });
    await settle();
    expect(onlineManager.isOnline()).toBe(false);
  });

  it("keeps current connectivity after a failed read and retries on the next foreground", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    network.get.mockRejectedValueOnce(new Error("native unavailable"));
    emitApp("active");
    await settle();
    expect(onlineManager.isOnline()).toBe(true);
    emitNetwork({ isConnected: false });
    emitApp("active");
    await settle();
    expect(onlineManager.isOnline()).toBe(true);
  });

  it("ignores a foreground read that finishes after teardown", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    let finish!: (value: { isConnected: boolean }) => void;
    network.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    emitApp("active");
    stop();
    stop = undefined;
    finish({ isConnected: false });
    await settle();
    expect(onlineManager.isOnline()).toBe(true);
  });

  it("removes subscriptions and ignores late native events after teardown", async () => {
    stop = startMobileQueryLifecycle();
    await settle();
    stop();
    stop = undefined;
    expect(network.remove).toHaveBeenCalledTimes(1);
    emitNetwork({ isConnected: false });
    refreshMobileQueryConnectivity();
    expect(network.get).toHaveBeenCalledTimes(1);
    expect(onlineManager.isOnline()).toBe(true);
  });
});
