import { describe, expect, it } from "vitest";
import {
  getMiniPlayerChromeOpacity,
  getMiniPlayerDockPose,
  getMiniPlayerReleaseSpring,
  getMiniPlayerReleaseTarget,
} from "./miniPlayerDockGeometry";

describe("mini-player edge docking", () => {
  it("keeps the expanded cover in its original inset and the dock hit target onscreen", () => {
    const expanded = getMiniPlayerDockPose(390, 58, 0, true);
    expect(expanded.x).toBe(41);
    expect(expanded.surfaceLeft).toBe(12);
    expect(expanded.surfaceWidth).toBe(366);
    const docked = getMiniPlayerDockPose(390, 58, 1, true);
    expect(docked.x).toBeCloseTo(370.4);
    expect(docked.size).toBe(56);
    expect(docked.radius).toBeCloseTo(14.32);
    expect(docked.surfaceLeft).toBe(322);
    expect(docked.surfaceWidth).toBe(68);
    expect((390 - (docked.x - docked.size / 2)) / docked.size).toBeCloseTo(
      0.85,
    );
    expect(getMiniPlayerDockPose(430, 58, 1, true).x).toBeCloseTo(410.4);
  });

  it("keeps the left rebound inside the overlay without resizing it or crossing the right wall", () => {
    const expanded = getMiniPlayerDockPose(390, 58, 0, true);
    const rebound = getMiniPlayerDockPose(390, 58, -0.04, true);
    const hardFlick = getMiniPlayerDockPose(390, 58, -1, true);
    expect(rebound.x).toBeLessThan(expanded.x);
    expect(hardFlick.x).toBeLessThan(rebound.x);
    expect(expanded.x - hardFlick.x).toBeLessThan(4);
    expect(hardFlick.x - hardFlick.size / 2).toBeGreaterThanOrEqual(
      expanded.surfaceLeft + 2,
    );
    expect(rebound.size).toBe(40);
    expect(rebound.surfaceLeft).toBe(expanded.surfaceLeft);
    expect(rebound.surfaceWidth).toBe(expanded.surfaceWidth);
    expect(getMiniPlayerDockPose(390, 58, 1.2, true).x).toBe(370.4);
  });

  it.each([
    { progress: 1, backing: 0, details: 0 },
    { progress: 6 / 329.4, backing: 1, details: 0.5 },
    { progress: 0, backing: 1, details: 1 },
    { progress: -0.04, backing: 1, details: 1 },
  ])(
    "reveals backed controls by position at progress $progress",
    ({ progress, backing, details }) => {
      const opacity = getMiniPlayerChromeOpacity(
        getMiniPlayerDockPose(390, 58, progress, true),
      );
      expect(opacity.backing).toBeCloseTo(backing);
      expect(opacity.details).toBeCloseTo(details);
    },
  );

  it("retains the position-driven reveal beside a landscape cutout", () => {
    expect(
      getMiniPlayerChromeOpacity(
        getMiniPlayerDockPose(844, 58, 0.04, true, 44, 44),
      ),
    ).toEqual({ backing: 1, details: 0.5 });
  });

  it("retains a fully visible floating tile beside a landscape cutout", () => {
    const pose = getMiniPlayerDockPose(844, 58, 1, true, 44, 44);
    expect(pose.atScreenEdge).toBe(false);
    expect(pose.marginRight).toBe(56);
    expect(pose.x).toBe(757);
    expect(pose.radius).toBeCloseTo(8.25);
  });

  it.each([
    { previous: 1, dx: -20, speed: 0, expected: 1 },
    { previous: 1, dx: -20, speed: -220, expected: 0 },
    { previous: 1, dx: -44, speed: 0, expected: 0 },
    { previous: 0, dx: 48, speed: 0, expected: 1 },
    { previous: 0, dx: 20, speed: 800, expected: 1 },
    { previous: 0, dx: 24, speed: 220, expected: 1 },
    { previous: 1, dx: -12, speed: -800, expected: 0 },
    { previous: 0, dx: 2, speed: 1200, expected: 0 },
  ])(
    "settles $previous with displacement $dx and velocity $speed to $expected",
    ({ previous, dx, speed, expected }) => {
      expect(getMiniPlayerReleaseTarget(previous, dx, speed, 330)).toBe(
        expected,
      );
    },
  );

  it("preserves release direction and physical speed across viewport widths", () => {
    expect(getMiniPlayerReleaseSpring(-1800, 300).velocity).toBe(-6);
    expect(getMiniPlayerReleaseSpring(-1800, 400).velocity).toBe(-4.5);
    expect(getMiniPlayerReleaseSpring(1800, 300).velocity).toBe(6);
    expect(getMiniPlayerReleaseSpring(-9000, 300).velocity).toBe(-12);
  });

  it("reduces braking and endpoint pull for faster flicks", () => {
    const slow = getMiniPlayerReleaseSpring(-150, 300);
    const fast = getMiniPlayerReleaseSpring(-1800, 300);
    expect(fast.damping).toBeLessThan(slow.damping);
    expect(fast.stiffness).toBeLessThan(slow.stiffness);
    expect(getMiniPlayerReleaseSpring(0, 300).velocity).toBe(0);
  });
});
