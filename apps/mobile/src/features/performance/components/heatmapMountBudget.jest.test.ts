import { createHeatmapMountBudget } from "./heatmapMountBudget";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("prioritizes visible weeks and waits for native layout, not elapsed time", () => {
  const budget = createHeatmapMountBudget((index) => index === 2);
  const overscan = jest.fn();
  const visible = jest.fn();
  const releaseOverscan = budget.request(1, overscan);
  const releaseVisible = budget.request(2, visible);

  jest.advanceTimersByTime(16);
  expect(visible).toHaveBeenCalledTimes(1);
  expect(overscan).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1000);
  expect(overscan).not.toHaveBeenCalled();

  releaseVisible();
  expect(overscan).not.toHaveBeenCalled();
  jest.advanceTimersByTime(16);
  expect(overscan).toHaveBeenCalledTimes(1);
  releaseOverscan();
  expect(jest.getTimerCount()).toBe(0);
});

it("cancels unmounted work without letting a stale acknowledgement release another week", () => {
  const budget = createHeatmapMountBudget(() => true);
  const canceled = jest.fn();
  const cancel = budget.request(0, canceled);
  cancel();
  expect(jest.getTimerCount()).toBe(0);

  const releaseFirst = budget.request(1, jest.fn());
  jest.advanceTimersByTime(16);
  const second = jest.fn();
  const releaseSecond = budget.request(2, second);
  releaseFirst();
  jest.advanceTimersByTime(16);
  expect(second).toHaveBeenCalledTimes(1);

  const third = jest.fn();
  const releaseThird = budget.request(3, third);
  releaseFirst();
  jest.advanceTimersByTime(1000);
  expect(third).not.toHaveBeenCalled();
  releaseSecond();
  releaseThird();
  expect(jest.getTimerCount()).toBe(0);
  expect(canceled).not.toHaveBeenCalled();
});

it("drains queued work before removing the cold-mount budget for history scrolling", () => {
  const budget = createHeatmapMountBudget(() => true);
  const releaseFirst = budget.request(1, jest.fn());
  jest.advanceTimersByTime(16);
  budget.finishWarmup();
  const second = jest.fn();
  const releaseSecond = budget.request(2, second);
  expect(second).not.toHaveBeenCalled();
  releaseFirst();
  jest.advanceTimersByTime(16);
  expect(second).toHaveBeenCalledTimes(1);
  releaseSecond();

  const history = jest.fn();
  budget.request(3, history)();
  expect(history).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});
