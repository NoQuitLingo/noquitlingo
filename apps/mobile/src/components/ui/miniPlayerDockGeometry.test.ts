import { describe, expect, it } from "vitest";
import {
  getMiniPlayerChromeMotion,
  getMiniPlayerChromeOpacity,
  getMiniPlayerDockPose,
  getMiniPlayerOverlayShadowOpacity,
  getMiniPlayerReleaseSpring,
  getMiniPlayerReleaseTarget,
} from "./miniPlayerDockGeometry";

describe("mini-player edge docking", () => {
  it("aligns the expanded cover with the plate while retaining the docked cover", () => {
    const expanded = getMiniPlayerDockPose(390, 58, 0, true);
    expect(expanded.size).toBe(56);
    expect(expanded.radius).toBe(15);
    expect(expanded.x - expanded.size / 2).toBe(13);
    expect(expanded.y - expanded.size / 2).toBe(1);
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

  it("rebounds the joined bar and cover together without resizing or crossing the right wall", () => {
    const expanded = getMiniPlayerDockPose(390, 58, 0, true);
    const rebound = getMiniPlayerDockPose(390, 58, -0.04, true);
    const hardFlick = getMiniPlayerDockPose(390, 58, -1, true);
    expect(rebound.x).toBeLessThan(expanded.x);
    expect(hardFlick.x).toBeLessThan(rebound.x);
    expect(expanded.x - hardFlick.x).toBeLessThan(4);
    expect(hardFlick.x - hardFlick.size / 2).toBeGreaterThan(9);
    expect(rebound.size).toBe(56);
    expect(rebound.surfaceLeft).toBeLessThan(expanded.surfaceLeft);
    expect(rebound.x - rebound.size / 2 - rebound.surfaceLeft).toBeCloseTo(1);
    expect(rebound.surfaceOffsetX).toBeCloseTo(rebound.x - expanded.x);
    expect(rebound.surfaceWidth).toBe(expanded.surfaceWidth);
    expect(getMiniPlayerDockPose(390, 58, 1.2, true).x).toBe(370.4);
  });

  it.each([0, 0.04, 0.5, 1, -0.04])(
    "keeps edge chrome opaque for spatial clipping at progress %s",
    (progress) => {
      expect(
        getMiniPlayerChromeOpacity(
          getMiniPlayerDockPose(390, 58, progress, true),
        ),
      ).toEqual({ backing: 1, details: 1 });
    },
  );

  it.each([0, 0.25, 0.5, 1, -0.04])(
    "keeps the reveal's right boundary fixed and the cover flush to the plate at %s",
    (progress) => {
      const pose = getMiniPlayerDockPose(390, 58, progress, true);
      const chrome = getMiniPlayerChromeMotion(pose);
      const viewportLeft = pose.surfaceLeft + 1 + chrome.viewportOffsetX;
      expect(viewportLeft).toBeCloseTo(13 + pose.surfaceOffsetX);
      expect(viewportLeft + 364).toBeCloseTo(377 + pose.surfaceOffsetX);
      const glassLeft = viewportLeft + chrome.contentOffsetX;
      expect(glassLeft).toBeCloseTo(pose.x - 28);
      expect(pose.x - pose.size / 2).toBeCloseTo(glassLeft);
    },
  );

  it("reveals the title before play, list and close as their full-size row is pulled out", () => {
    // Leading edges in a 390pt bar, in the expanded row's local coordinates.
    const elements = [68, 252, 292, 332];
    const visibleAt = (progress: number) => {
      const pose = getMiniPlayerDockPose(390, 58, progress, true);
      const { contentOffsetX } = getMiniPlayerChromeMotion(pose);
      return elements.map((left) => left + contentOffsetX < 364);
    };
    expect(visibleAt(1)).toEqual([false, false, false, false]);
    expect(visibleAt(0.5)).toEqual([true, false, false, false]);
    expect(visibleAt(0.3)).toEqual([true, true, false, false]);
    expect(visibleAt(0.15)).toEqual([true, true, true, false]);
    expect(visibleAt(0)).toEqual([true, true, true, true]);
  });

  it.each([320, 430])(
    "keeps the exposed plate shadow on small pulls and hands it off near the dock (%spt)",
    (width) => {
      const opacity = (progress: number) =>
        getMiniPlayerOverlayShadowOpacity(
          getMiniPlayerDockPose(width, 58, progress, true),
        );
      expect(opacity(0)).toBe(1);
      expect(opacity(-0.04)).toBe(1);
      expect(opacity(0.1)).toBe(1);
      expect(opacity(0.5)).toBe(1);
      expect(opacity(0.85)).toBeGreaterThan(0);
      expect(opacity(0.85)).toBeLessThan(1);
      expect(opacity(1)).toBe(0);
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
