import { describe, expect, it } from "vitest";
import {
  getMiniPlayerColorEcho,
  getMiniPlayerOverlayShadowOpacity,
} from "./miniPlayerColorEcho";

describe("mini-player Color Echo", () => {
  it("fades the plate shadow early and leaves the collapsed dock shadow unchanged", () => {
    expect(getMiniPlayerOverlayShadowOpacity(0)).toBe(1);
    expect(getMiniPlayerOverlayShadowOpacity(-0.04)).toBe(1);
    expect(getMiniPlayerOverlayShadowOpacity(0.1)).toBeCloseTo(0.5);
    expect(getMiniPlayerOverlayShadowOpacity(0.2)).toBe(0);
    expect(getMiniPlayerOverlayShadowOpacity(1)).toBe(0);
  });

  it("uses the dominant artwork color for a restrained, opaque tint", () => {
    const pixels = new Uint8Array([
      255, 230, 0, 255, 255, 230, 0, 255, 255, 230, 0, 255, 0, 0, 0, 255, 255,
      255, 255, 255,
    ]);
    const echo = getMiniPlayerColorEcho(pixels, [1, 1, 1, 1], false);
    expect(echo[0]).toBe(1);
    expect(echo[1]).toBeCloseTo(0.97647);
    expect(echo[2]).toBeCloseTo(0.76);
    expect(echo[3]).toBe(1);
  });

  it("groups nearby artwork colors instead of letting uniform text dominate", () => {
    const pixels = new Uint8Array([
      250, 225, 0, 255, 255, 230, 5, 255, 248, 237, 1, 255, 255, 255, 255, 255,
      255, 255, 255, 255,
    ]);
    const echo = getMiniPlayerColorEcho(pixels, [1, 1, 1, 1], false);
    expect(echo[2]).toBeCloseTo(0.7656, 3);
  });

  it("keeps a black cover's neutral echo very subtle", () => {
    const echo = getMiniPlayerColorEcho(
      new Uint8Array([0, 0, 0, 255]),
      [1, 1, 1, 1],
      false,
    );
    expect(Array.from(echo).slice(0, 3)).toEqual([
      expect.closeTo(0.92),
      expect.closeTo(0.92),
      expect.closeTo(0.92),
    ]);
  });

  it("uses a lighter touch in dark mode and always produces an opaque surface", () => {
    const echo = getMiniPlayerColorEcho(
      new Uint8Array([0, 128, 255, 255]),
      [0.1, 0.1, 0.1, 0.3],
      true,
    );
    expect(echo[0]).toBeCloseTo(0.088);
    expect(echo[1]).toBeCloseTo(0.14824);
    expect(echo[2]).toBeCloseTo(0.208);
    expect(echo[3]).toBe(1);
  });

  it("falls back to the current theme surface without sampling transparent pixels", () => {
    for (const pixels of [null, new Uint8Array([255, 0, 0, 0])]) {
      const echo = getMiniPlayerColorEcho(pixels, [0.1, 0.1, 0.1, 0.5], false);
      expect(echo[0]).toBeCloseTo(0.1);
      expect(echo[1]).toBeCloseTo(0.1);
      expect(echo[2]).toBeCloseTo(0.1);
      expect(echo[3]).toBe(1);
    }
  });
});
