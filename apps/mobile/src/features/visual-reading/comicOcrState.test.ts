import { describe, expect, it } from "vitest";

import {
  getComicOcrOverlayRect,
  getComicOcrTokens,
  isComicOcrGeometryInteractive,
  normalizeComicOcrDisplayText,
} from "./comicReaderState";

describe("mobile comic OCR state", () => {
  it("maps OCR original-image pixel boxes into rendered image coordinates", () => {
    expect(
      getComicOcrOverlayRect({
        bbox: { x: 100, y: 200, width: 300, height: 100 },
        imageWidth: 1000,
        imageHeight: 2000,
        renderedWidth: 500,
        renderedHeight: 1000,
      }),
    ).toEqual({ left: 50, top: 100, width: 150, height: 50 });
  });

  it("clips OCR rendered boxes to the visible rendered image", () => {
    expect(
      getComicOcrOverlayRect({
        bbox: { x: 900, y: 1900, width: 200, height: 200 },
        imageWidth: 1000,
        imageHeight: 2000,
        renderedWidth: 500,
        renderedHeight: 1000,
      }),
    ).toEqual({ left: 450, top: 950, width: 50, height: 50 });
  });

  it("rejects untrusted OCR geometry for positioned mobile overlays", () => {
    expect(
      isComicOcrGeometryInteractive({
        coordinateSpace: "original_image_pixels",
        coordinateUnit: "pixel",
        geometryBackprojected: true,
        imageWidth: 1200,
        imageHeight: 1800,
        pageWidth: 1200,
        pageHeight: 1800,
      }),
    ).toBe(true);

    expect(
      isComicOcrGeometryInteractive({
        coordinateSpace: "unknown",
        coordinateUnit: "unknown",
        geometryBackprojected: false,
        imageWidth: 1200,
        imageHeight: 1800,
        pageWidth: 1200,
        pageHeight: 1800,
      }),
    ).toBe(false);

    expect(
      isComicOcrGeometryInteractive({
        coordinateSpace: "original_image_pixels",
        coordinateUnit: "pixel",
        geometryBackprojected: true,
        imageWidth: 1200,
        imageHeight: 1800,
        pageWidth: 900,
        pageHeight: 1800,
      }),
    ).toBe(false);
  });

  it("splits OCR region text into lookup tokens", () => {
    expect(getComicOcrTokens("Hello, don't stop at 42.")).toEqual([
      "Hello",
      "don't",
      "stop",
      "at",
      "42",
    ]);
  });

  it("collapses OCR line breaks for compact mobile display", () => {
    expect(
      normalizeComicOcrDisplayText("SHIVER MY\nMIZZEN  MAST\r\nBUT HE'S A RUM UN"),
    ).toBe("SHIVER MY MIZZEN MAST BUT HE'S A RUM UN");
  });
});
