import { cloneElement, isValidElement, type ReactNode } from "react";

type GestureHandler = (...args: unknown[]) => unknown;
type GestureCall = { method: string; args: unknown[] };
type ChainableGestureMock = {
  [key: string]: unknown;
  __calls: GestureCall[];
  __gestures?: unknown[];
  __handlers: Record<string, GestureHandler>;
  __type: string;
};

const CHAINABLE_METHODS = [
  "activeOffsetX",
  "activeOffsetY",
  "blocksExternalGesture",
  "disallowInterruption",
  "enabled",
  "failOffsetX",
  "failOffsetY",
  "hitSlop",
  "manualActivation",
  "maxPointers",
  "minDistance",
  "minPointers",
  "numberOfTaps",
  "onBegin",
  "onChange",
  "onEnd",
  "onFinalize",
  "onStart",
  "onTouchesDown",
  "onTouchesMove",
  "onTouchesUp",
  "onUpdate",
  "requireExternalGestureToFail",
  "shouldActivateOnStart",
  "shouldCancelWhenOutside",
  "simultaneousWithExternalGesture",
  "withRef",
  "withTestId",
  "runOnJS",
];

const createGestureMock = (
  type: string,
  gestures?: unknown[],
): ChainableGestureMock => {
  const gesture: ChainableGestureMock = {
    __calls: [],
    __gestures: gestures,
    __handlers: {},
    __type: type,
  };
  for (const method of CHAINABLE_METHODS) {
    gesture[method] = (...args: unknown[]) => {
      gesture.__calls.push({ method, args });
      if (method.startsWith("on") && typeof args[0] === "function") {
        gesture.__handlers[method] = args[0] as GestureHandler;
      }
      return gesture;
    };
  }
  return gesture;
};

export const Gesture = {
  Native: () => createGestureMock("Native"),
  Pan: () => createGestureMock("Pan"),
  Pinch: () => createGestureMock("Pinch"),
  Tap: () => createGestureMock("Tap"),
  Exclusive: (...gestures: unknown[]) =>
    createGestureMock("Exclusive", gestures),
  Race: (...gestures: unknown[]) => createGestureMock("Race", gestures),
  Simultaneous: (...gestures: unknown[]) =>
    createGestureMock("Simultaneous", gestures),
};

export function GestureDetector({
  gesture,
  children,
}: {
  gesture?: unknown;
  children: ReactNode;
}) {
  if (isValidElement(children)) {
    return cloneElement(children, { gesture } as Record<string, unknown>);
  }
  return <>{children}</>;
}

export {
  FlatList,
  ScrollView,
  View as GestureHandlerRootView,
} from "react-native";
