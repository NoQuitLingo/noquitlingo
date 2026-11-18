import { act, renderHook } from "@testing-library/react-native";
import { ReduceMotion, withTiming } from "react-native-reanimated";
import { useSmoothedProgress } from "./useSmoothedProgress";

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  withTiming: jest.fn((value) => value),
}));

it("eases measured increases only and immediately respects corrections or restarts", () => {
  const { result, rerender } = renderHook(
    ({ progress }) => useSmoothedProgress(progress),
    { initialProps: { progress: 0.2 } },
  );
  expect(result.current.value).toBe(0.2);
  jest.mocked(withTiming).mockClear();
  rerender({ progress: 0.4 });
  expect(withTiming).toHaveBeenCalledWith(
    0.4,
    expect.objectContaining({ reduceMotion: ReduceMotion.System }),
  );
  jest.mocked(withTiming).mockClear();
  rerender({ progress: 0.4 });
  expect(withTiming).not.toHaveBeenCalled();
  act(() => {
    result.current.value = 0.35;
  });
  rerender({ progress: 0.1 });
  expect(result.current.value).toBe(0.1);
  expect(withTiming).not.toHaveBeenCalled();
  rerender({ progress: Number.NaN });
  expect(result.current.value).toBe(0);
});
