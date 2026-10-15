import { act, renderHook } from "@testing-library/react-native";
import { ReduceMotion, withTiming } from "react-native-reanimated";
import { useModalSheetMotion } from "./useModalSheetMotion";

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  withTiming: jest.fn((value) => value),
}));

beforeEach(() => jest.clearAllMocks());

it("closes the owner immediately, retains the exit, and releases the modal on completion", () => {
  const onClose = jest.fn();
  const { result, rerender } = renderHook(
    ({ visible }) => useModalSheetMotion(visible, onClose, 800),
    { initialProps: { visible: true } },
  );
  expect(withTiming).toHaveBeenCalledWith(
    0,
    expect.objectContaining({ reduceMotion: ReduceMotion.System }),
  );
  act(() => {
    result.current.close();
    result.current.close();
  });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(result.current.backdropVisible).toBe(false);
  rerender({ visible: false });
  expect(result.current.presented).toBe(true);
  const completion = jest
    .mocked(withTiming)
    .mock.calls.findLast((call) => call[2])![2]!;
  act(() => completion(true));
  expect(result.current.presented).toBe(false);
});

it("does not replay on content renders or let an old exit hide a reopened sheet", () => {
  const onClose = jest.fn();
  const { result, rerender } = renderHook(
    ({ visible }) => useModalSheetMotion(visible, onClose, 800),
    { initialProps: { visible: true } },
  );
  jest.mocked(withTiming).mockClear();
  rerender({ visible: true });
  expect(withTiming).not.toHaveBeenCalled();
  rerender({ visible: false });
  const completion = jest
    .mocked(withTiming)
    .mock.calls.findLast((call) => call[2])![2]!;
  rerender({ visible: true });
  act(() => completion(true));
  expect(result.current.presented).toBe(true);
  expect(result.current.backdropVisible).toBe(true);
});
