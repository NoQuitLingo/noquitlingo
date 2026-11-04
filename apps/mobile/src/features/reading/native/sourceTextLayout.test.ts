import { describe, expect, it } from "vitest";
import {
  getNativeSourceRowStyle,
  getNativeSourceTextStyle,
  nativeFirstLineWidth,
} from "./sourceTextLayout";

describe("native source typography", () => {
  it("scales inert indentation with font metrics while bounding narrow content", () => {
    expect(nativeFirstLineWidth(2, 18, 1, 320)).toBe(36);
    expect(nativeFirstLineWidth(2, 18, 2, 320)).toBe(72);
    expect(nativeFirstLineWidth(4, 18, 3, 100)).toBe(30);
    expect(nativeFirstLineWidth(0, 18, 1, 320)).toBe(0);
  });
  it("does not imitate full justification with gaps between token hosts", () => {
    expect(getNativeSourceRowStyle("justify")).toEqual({
      justifyContent: "flex-start",
    });
    expect(getNativeSourceTextStyle("center")).toEqual({ textAlign: "center" });
    expect(getNativeSourceTextStyle("end")).toEqual({ textAlign: "right" });
    expect(getNativeSourceRowStyle()).toBeUndefined();
  });
});
