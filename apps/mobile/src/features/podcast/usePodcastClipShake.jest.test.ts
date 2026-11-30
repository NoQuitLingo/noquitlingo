import {
  act,
  cleanupAsync,
  renderHookAsync,
} from "@testing-library/react-native";
import { Accelerometer } from "expo-sensors";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { usePodcastClipShake } from "./usePodcastClipShake";

jest.mock("expo-sensors", () => ({
  Accelerometer: {
    addListener: jest.fn(),
    isAvailableAsync: jest.fn(),
    setUpdateInterval: jest.fn(),
  },
}));

type Listener = Parameters<typeof Accelerometer.addListener>[0];
let stream: Listener | undefined;
const originalState = AppState.currentState;
const subscribe = (listener: Listener) => {
  stream = listener;
  return {
    remove: () => {
      stream = undefined;
    },
  };
};
function shake(listener = stream) {
  const end = 1000 + performance.now() / 1000;
  [0, 3, 3, -3, -3].forEach((x, i) =>
    listener?.({ x, y: 0, z: 1, timestamp: end - (4 - i) * 0.02 }),
  );
}
async function changeState(next: AppStateStatus) {
  await act(async () => {
    AppState.currentState = next;
    const change = jest
      .mocked(AppState.addEventListener)
      .mock.calls.find(([event]) => event === "change")!;
    change[1](next);
  });
}
async function elapse(ms: number) {
  await act(async () => jest.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "android");
  jest.useFakeTimers();
  AppState.currentState = "active";
  jest.mocked(AppState.addEventListener).mockClear();
  jest
    .mocked(Accelerometer.isAvailableAsync)
    .mockReset()
    .mockResolvedValue(true);
  jest
    .mocked(Accelerometer.addListener)
    .mockReset()
    .mockImplementation(subscribe);
});
afterEach(async () => {
  await cleanupAsync();
  stream = undefined;
  AppState.currentState = originalState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("catches the first shake on return without waiting for native discovery of a sensor that already delivered samples", async () => {
  const onShake = jest.fn();
  await renderHookAsync(() => usePodcastClipShake(true, 3, onShake));
  act(() => stream?.({ x: 0, y: 0, z: 1, timestamp: 0 }));
  await changeState("background");
  // A busy bridge has not answered another availability check when the user shakes.
  jest
    .mocked(Accelerometer.isAvailableAsync)
    .mockImplementation(() => new Promise<boolean>(() => {}));
  await changeState("active");
  act(() => shake());
  expect(onShake).toHaveBeenCalledTimes(1);
});

it.each([
  ["android", 6550, 7],
  ["ios", 3490, 3],
] as const)(
  "measures slow warm returns on %s from the first fresh reading, not the shake",
  async (os, waitMs, seconds) => {
    jest.replaceProperty(Platform, "OS", os);
    const onShake = jest.fn();
    const unavailable = jest.fn();
    const { result } = await renderHookAsync(() =>
      usePodcastClipShake(true, 3, onShake, unavailable),
    );
    act(() => stream?.({ x: 0, y: 0, z: 1, timestamp: 1000 }));
    await changeState("background");
    await elapse(60_000);
    await changeState("active");
    const resumed = stream;
    // Replayed at registration, but sampled just after the last pre-lock reading.
    act(() => resumed?.({ x: 0, y: 0, z: 1, timestamp: 1000.02 }));
    await elapse(waitMs);
    expect(unavailable).not.toHaveBeenCalled();
    act(() =>
      resumed?.({
        x: 0,
        y: 0,
        z: 1,
        timestamp: 1000 + performance.now() / 1000,
      }),
    );
    await elapse(2500);
    act(() => shake(resumed));
    expect(result.current).toBe(true);
    expect(onShake).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ seconds }),
    );
    await elapse(8500);
    act(() => shake());
    expect(onShake).toHaveBeenLastCalledWith(expect.any(Function), undefined);
  },
);

it("recognizes a shake after a long background stay even if the first resumed subscription delivers no readings", async () => {
  const onShake = jest.fn();
  const unavailable = jest.fn();
  await renderHookAsync(() =>
    usePodcastClipShake(true, 3, onShake, unavailable),
  );
  act(() => shake());
  expect(onShake).toHaveBeenCalledTimes(1);
  const retired = stream;
  await changeState("background");
  await elapse(10 * 60_000);
  act(() => shake(retired));
  expect(onShake).toHaveBeenCalledTimes(1);

  // Expo returns a listener handle even when native registration delivers nothing.
  jest
    .mocked(Accelerometer.addListener)
    .mockImplementationOnce(() => ({ remove: jest.fn() }));
  await changeState("active");
  await elapse(10_000);
  act(() => shake());
  expect(onShake).toHaveBeenCalledTimes(2);
  expect(onShake).toHaveBeenLastCalledWith(
    expect.any(Function),
    expect.objectContaining({ seconds: 10 }),
  );
  expect(unavailable).not.toHaveBeenCalled();
});

it("does not label a slow mount, inactive interruption, or a return of exactly two seconds", async () => {
  const onShake = jest.fn();
  AppState.currentState = "unknown";
  await renderHookAsync(() => usePodcastClipShake(true, 3, onShake));
  await changeState("background");
  await changeState("active");
  await elapse(4000);
  act(() => shake());
  await changeState("inactive");
  await changeState("active");
  await elapse(4000);
  act(() => shake());
  await changeState("background");
  await changeState("inactive");
  await changeState("active");
  await elapse(2000);
  act(() =>
    stream?.({ x: 0, y: 0, z: 1, timestamp: 1000 + performance.now() / 1000 }),
  );
  await elapse(3000);
  act(() => shake());
  expect(onShake.mock.calls.map(([, delay]) => delay)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

it("reports persistent silence once, but accepts late readings from the live subscription only", async () => {
  const onShake = jest.fn();
  const unavailable = jest.fn();
  const { result } = await renderHookAsync(() =>
    usePodcastClipShake(true, 3, onShake, unavailable),
  );
  const retired = stream;
  await elapse(10_000);
  act(() => shake(retired));
  await elapse(10_000);
  expect(onShake).not.toHaveBeenCalled();
  expect(Accelerometer.addListener).toHaveBeenCalledTimes(2);
  expect(unavailable).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(false);

  act(() => shake());
  expect(onShake).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(true);
});
