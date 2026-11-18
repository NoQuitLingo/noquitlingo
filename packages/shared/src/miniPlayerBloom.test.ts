import { describe, expect, it } from "vitest";
import { getBloomPalette, getBloomTextureSize } from "./miniPlayerBloom";

describe("mini-player cover material", () => {
  it("keeps a colored cover's hue despite a white border and transparent padding", () => {
    const palette = getBloomPalette(
      new Uint8Array([
        255, 255, 255, 255, 255, 255, 255, 255, 240, 60, 30, 255, 0, 255, 0, 0,
      ]),
    );
    expect(palette.color).toEqual([240 / 255, 60 / 255, 30 / 255]);
    expect(palette.fog[0]).toBeGreaterThan(palette.fog[1]);
    expect(palette.fog[1]).toBeGreaterThan(palette.fog[2]);
  });

  it("keeps grayscale artwork neutral instead of inventing an accent", () => {
    const palette = getBloomPalette(
      new Uint8Array([0, 0, 0, 255, 255, 255, 255, 255]),
    );
    expect(palette.color).toEqual([0.5, 0.5, 0.5]);
    expect(palette.fog[0]).toBeCloseTo(palette.fog[1]);
    expect(palette.fog[1]).toBeCloseTo(palette.fog[2]);
  });

  it("returns finite colors for missing pixels", () => {
    const palette = getBloomPalette(new Uint8Array());
    expect(
      [...palette.color, ...palette.fog].every(
        (v) => Number.isFinite(v) && v >= 0 && v <= 1,
      ),
    ).toBe(true);
  });

  it("preserves proportions while bounding ordinary and extreme artwork textures", () => {
    expect(getBloomTextureSize(600, 900)).toEqual({ width: 48, height: 72 });
    expect(getBloomTextureSize(10000, 100)).toEqual({ width: 256, height: 3 });
    expect(getBloomTextureSize(20, 30)).toEqual({ width: 20, height: 30 });
  });
});
