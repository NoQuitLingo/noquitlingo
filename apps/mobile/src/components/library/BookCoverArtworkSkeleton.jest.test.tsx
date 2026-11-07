import React, { useRef } from "react";
import { AccessibilityInfo, AppState, StyleSheet } from "react-native";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import * as Reanimated from "react-native-reanimated";
import type { FrameInfo, SharedValue } from "react-native-reanimated";

import {
  BookCoverAnimationProvider,
  getBookCoverPulse,
  getBookCoverRotation,
} from "./BookCoverAnimation";
import {
  BookCoverArtworkSkeleton,
  StaticBookCoverArtworkSkeleton,
} from "./BookCoverArtworkSkeleton";
import { MobileLibraryCoverPlaceholder } from "./MobileLibraryCoverPlaceholder";
import { MobileLibraryGridSkeleton } from "./MobileLibraryGridSkeleton";
import { SourceShelfSkeletonRow } from "../../features/sources/screens/SourceShelfSkeleton";

let onFrame: (frame: FrameInfo) => void;
let frameActive = false;
let previousAppState: typeof AppState.currentState;

beforeEach(() => {
  previousAppState = AppState.currentState;
  AppState.currentState = "active";
  frameActive = false;
  // Preserve hook values across rerenders; the upstream mock recreates them.
  jest
    .spyOn(Reanimated, "useSharedValue")
    .mockImplementation(
      <Value,>(initial: Value) =>
        useRef({ value: initial } as SharedValue<Value>).current,
    );
  const frame = {
    setActive: (active: boolean) => {
      frameActive = active;
    },
    isActive: false,
    callbackId: 1,
  };
  jest.spyOn(Reanimated, "useFrameCallback").mockImplementation((callback) => {
    onFrame = callback;
    return frame;
  });
  jest
    .spyOn(Reanimated, "useAnimatedReaction")
    .mockImplementation(
      <Value,>(
        prepare: () => Value,
        reaction: (value: Value, previous: Value | null) => void,
      ) => {
        const previous = useRef<Value | null>(null);
        const value = prepare();
        if (value !== previous.current) {
          reaction(value, previous.current);
          previous.current = value;
        }
      },
    );
});

afterEach(() => {
  AppState.currentState = previousAppState;
  jest.restoreAllMocks();
});

function advanceFrame(delta: number) {
  act(() => {
    if (frameActive) {
      onFrame({
        timestamp: delta,
        timeSincePreviousFrame: delta,
        timeSinceFirstFrame: delta,
      });
    }
  });
}

const points = () =>
  screen.getAllByTestId("book-cover-points", { includeHiddenElements: true });
const dots = () =>
  screen.getAllByTestId("book-cover-point", { includeHiddenElements: true });

it("renders the static four-point indicator without allocating animation state", () => {
  render(<StaticBookCoverArtworkSkeleton />);
  expect(points()).toHaveLength(1);
  expect(dots()).toHaveLength(4);
  expect(Reanimated.useSharedValue).not.toHaveBeenCalled();
  expect(Reanimated.useFrameCallback).not.toHaveBeenCalled();
  dots().forEach((dot) => expect(dot).toHaveStyle({ opacity: 0.45 }));
});

it("preserves the 2.8-second linear orbit and staggered 2.4-second breathing", () => {
  expect([0, 350, 700, 1400, 2100, 2800].map(getBookCoverRotation)).toEqual([
    0, 45, 90, 180, 270, 0,
  ]);
  expect(getBookCoverPulse(0, 0)).toEqual({ opacity: 0.25, scale: 0.8 });
  expect(getBookCoverPulse(1080, 0)).toEqual({ opacity: 0.9, scale: 1 });
  expect(getBookCoverPulse(2400, 0)).toEqual({ opacity: 0.25, scale: 0.8 });
  expect(getBookCoverPulse(630, 1)).toEqual({ opacity: 0.9, scale: 1 });
  expect(getBookCoverPulse(270, 0).opacity).toBeCloseTo(0.333955, 5);
});

it("keeps the visible phase when loading rows are replaced with new cover instances", async () => {
  const loading = () => (
    <BookCoverAnimationProvider>
      <SourceShelfSkeletonRow label="Loading books" />
    </BookCoverAnimationProvider>
  );
  const { rerender } = render(loading());
  await waitFor(() => expect(frameActive).toBe(true));
  advanceFrame(630);
  rerender(loading());
  expect(points()[0]).toHaveStyle({ transform: [{ rotate: "81deg" }] });
  expect(dots()[1]).toHaveStyle({ opacity: 0.9, transform: [{ scale: 1 }] });
  const oldPoints = points()[0];
  const oldDots = dots()
    .slice(0, 4)
    .map((dot) => StyleSheet.flatten(dot.props.style));

  rerender(
    <BookCoverAnimationProvider>
      <BookCoverArtworkSkeleton />
    </BookCoverAnimationProvider>,
  );
  expect(points()[0]).not.toBe(oldPoints);
  expect(points()[0]).toHaveStyle({ transform: [{ rotate: "81deg" }] });
  dots().forEach((dot, index) => {
    expect(dot).toHaveStyle({
      opacity: oldDots[index].opacity,
      transform: oldDots[index].transform,
    });
  });
});

it("shares the approved loader with non-Home library grids and stops after artwork is ready", async () => {
  const { rerender } = render(
    <BookCoverAnimationProvider>
      <MobileLibraryGridSkeleton label="Loading library" rowCount={1} />
    </BookCoverAnimationProvider>,
  );
  await waitFor(() => expect(frameActive).toBe(true));
  expect(points()).toHaveLength(2);
  advanceFrame(630);
  const cover = (ready: boolean) => (
    <BookCoverAnimationProvider>
      <MobileLibraryCoverPlaceholder ready={ready} />
    </BookCoverAnimationProvider>
  );
  rerender(cover(false));
  expect(points()[0]).toHaveStyle({ transform: [{ rotate: "81deg" }] });
  rerender(cover(true));
  expect(frameActive).toBe(false);
});

it("seeds native insertion from the live phase after a delayed JS render", async () => {
  const cover = (key: string) => (
    <BookCoverAnimationProvider>
      <BookCoverArtworkSkeleton key={key} />
    </BookCoverAnimationProvider>
  );
  const { rerender } = render(cover("loading"));
  await waitFor(() => expect(frameActive).toBe(true));
  advanceFrame(630);
  rerender(cover("real-card"));
  expect(points()[0]).toHaveStyle({ transform: [{ rotate: "81deg" }] });
  const enterOrbit = points()[0].props.entering;
  const enterPoint = dots()[0].props.entering;

  // Do not rerender: JS has prepared the new view, but the old view/clock
  // continue before native inserts it. The capture showed this gap at ~180ms.
  advanceFrame(450);
  const orbit = enterOrbit();
  expect(orbit).toEqual({
    initialValues: { transform: [{ rotate: "138.85714285714286deg" }] },
    animations: { transform: [{ rotate: "138.85714285714286deg" }] },
  });
  expect(orbit.animations.transform).not.toBe(orbit.initialValues.transform);
  expect(enterPoint()).toEqual({
    initialValues: { opacity: 0.9, transform: [{ scale: 1 }] },
    animations: { opacity: 0.9, transform: [{ scale: 1 }] },
  });
});

it("freezes a completed cover while others continue and stops the idle clock", async () => {
  const covers = (first: boolean, second: boolean) => (
    <BookCoverAnimationProvider>
      <BookCoverArtworkSkeleton animated={first} />
      <BookCoverArtworkSkeleton animated={second} />
    </BookCoverAnimationProvider>
  );
  const { rerender } = render(covers(true, true));
  await waitFor(() => expect(frameActive).toBe(true));
  advanceFrame(630);
  rerender(covers(false, true));
  advanceFrame(700);
  rerender(covers(false, true));
  expect(points()[0]).toHaveStyle({ transform: [{ rotate: "81deg" }] });
  expect(points()[1]).toHaveStyle({ transform: [{ rotate: "171deg" }] });
  expect(dots()[1]).toHaveStyle({ opacity: 0.9, transform: [{ scale: 1 }] });

  rerender(covers(false, false));
  expect(frameActive).toBe(false);
});

it("keeps reduced-motion indicators static without running the clock", async () => {
  jest.spyOn(Reanimated, "useReducedMotion").mockReturnValue(true);
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  render(<BookCoverArtworkSkeleton />);
  await waitFor(() => {
    expect(frameActive).toBe(false);
    expect(points()[0]).toHaveStyle({ transform: [{ rotate: "0deg" }] });
    dots().forEach((dot) => {
      expect(dot).toHaveStyle({ opacity: 0.45, transform: [{ scale: 1 }] });
    });
  });
});

it("fills the cover instead of collapsing to the loading indicator's height", () => {
  render(<BookCoverArtworkSkeleton animated={false} />);
  expect(
    screen.getByTestId("book-cover-artwork-skeleton", {
      includeHiddenElements: true,
    }),
  ).toHaveStyle({
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  });
});
