import { describe, expect, it } from "vitest";

import { mapContentOcrResultToComicOverlay } from "./comicReaderState";

describe("mapContentOcrResultToComicOverlay", () => {
  it("maps ready OCR results with clickable regions into mobile overlay state", () => {
    expect(
      mapContentOcrResultToComicOverlay({
        source_type: "comic",
        source_id: "comic:book-one:0",
        target: { kind: "page", id: "2", index: 2 },
        status: "ready",
        image_width: 1200,
        image_height: 1800,
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        geometry_backprojected: true,
        regions: [
          {
            id: "region-1",
            text: "Hello from OCR",
            reading_order: 0,
            bbox: { x: 100, y: 200, width: 300, height: 80 },
            confidence: 0.9,
            recognition_confidence: 0.8,
            geometry_quality: "provider",
            geometry_source: "line_detector",
          },
          {
            id: "empty",
            text: "  ",
            reading_order: 1,
            bbox: { x: 1, y: 1, width: 10, height: 10 },
            geometry_quality: "provider",
            geometry_source: "line_detector",
          },
        ],
      }),
    ).toEqual({
      sourceId: "comic:book-one:0",
      pageIndex: 2,
      imageWidth: 1200,
      imageHeight: 1800,
      coordinateSpace: "original_image_pixels",
      coordinateUnit: "pixel",
      geometryBackprojected: true,
      regions: [
        {
          id: "region-1",
          text: "Hello from OCR",
          bbox: { x: 100, y: 200, width: 300, height: 80 },
          confidence: 0.9,
          geometryQuality: "provider",
          geometrySource: "line_detector",
        },
      ],
    });
  });

  it("returns null when OCR is not ready or has no usable geometry", () => {
    expect(mapContentOcrResultToComicOverlay(null)).toBeNull();
    expect(
      mapContentOcrResultToComicOverlay({
        source_type: "comic",
        source_id: "comic:book-one:0",
        target: { kind: "page", id: "2", index: 2 },
        status: "no_text",
        image_width: 1200,
        image_height: 1800,
        coordinate_space: "original_image_pixels",
        coordinate_unit: "pixel",
        geometry_backprojected: true,
        regions: [],
      }),
    ).toBeNull();
  });
});
