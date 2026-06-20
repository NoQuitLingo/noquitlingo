import React from "react";
import { render } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { useComicZoomGesture, type ComicZoomPanAxis } from "./useComicZoomGesture";

type GestureCall = { method: string; args: unknown[] };
type InspectableGesture = {
  __calls?: GestureCall[];
  __gestures?: InspectableGesture[];
  __handlers?: Record<string, (...args: unknown[]) => unknown>;
  __type?: string;
};

function findGestureCall(gesture: InspectableGesture, method: string) {
  return gesture.__calls?.find((call) => call.method === method);
}

function renderZoomHook({
  onGestureSettled = vi.fn(),
  panAxis = "horizontal",
}: {
  onGestureSettled?: () => void;
  panAxis?: ComicZoomPanAxis;
} = {}) {
  let latest: ReturnType<typeof useComicZoomGesture> | null = null;

  function Harness() {
    latest = useComicZoomGesture({
      containerHeight: 800,
      containerWidth: 400,
      contentHeight: 900,
      contentWidth: 360,
      onGestureSettled,
      panAxis,
    });
    return null;
  }

  render(<Harness />);
  if (!latest) throw new Error("useComicZoomGesture did not render");
  return latest;
}

describe("useComicZoomGesture", () => {
  it("builds a pinch-plus-pan gesture with horizontal scroll protection", () => {
    const zoom = renderZoomHook({ panAxis: "horizontal" });
    const zoomGesture = zoom.zoomGesture as InspectableGesture;
    const [pinchGesture, panGesture] = zoomGesture.__gestures ?? [];

    expect(zoom.zoomAnimatedStyle).toMatchObject({
      transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }],
    });
    expect(zoom.scrollNativeGesture).toMatchObject({ __type: "Native" });
    expect(zoomGesture.__type).toBe("Simultaneous");
    expect(pinchGesture).toMatchObject({ __type: "Pinch" });
    expect(panGesture).toMatchObject({ __type: "Pan" });
    expect(findGestureCall(pinchGesture, "simultaneousWithExternalGesture")?.args).toEqual([
      zoom.scrollNativeGesture,
    ]);
    expect(findGestureCall(panGesture, "enabled")?.args).toEqual([false]);
    expect(findGestureCall(panGesture, "maxPointers")?.args).toEqual([1]);
    expect(findGestureCall(panGesture, "activeOffsetX")?.args).toEqual([[-12, 12]]);
    expect(findGestureCall(panGesture, "failOffsetY")?.args).toEqual([[-12, 12]]);
  });

  it("leaves vertical pan available in two-axis zoom mode", () => {
    const zoom = renderZoomHook({ panAxis: "both" });
    const panGesture = (zoom.zoomGesture as InspectableGesture).__gestures?.[1];

    expect(findGestureCall(panGesture ?? {}, "activeOffsetX")).toBeUndefined();
    expect(findGestureCall(panGesture ?? {}, "failOffsetY")).toBeUndefined();
  });

  it("notifies when pinch and pan gestures settle", () => {
    const onGestureSettled = vi.fn();
    const zoom = renderZoomHook({ onGestureSettled });
    const [pinchGesture, panGesture] =
      (zoom.zoomGesture as InspectableGesture).__gestures ?? [];

    pinchGesture.__handlers?.onFinalize?.();
    panGesture.__handlers?.onEnd?.();

    expect(onGestureSettled).toHaveBeenCalledTimes(2);
  });
});
