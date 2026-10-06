import { describe, expect, it } from "vitest";
import { utf8ByteLength } from "../clientCache/identity";
import { LOCAL_DATA_LIMITS } from "../localData/contracts";
import {
  parsePdfAnnotation,
  parsePdfAnnotationInput,
  type PdfAnnotationInput,
} from "./contracts";

const input: PdfAnnotationInput = {
  source_type: "pdf",
  source_id: "pdf:book:0",
  annotation_type: "highlight",
  document_revision: `sha256:${"a".repeat(64)}`,
  page_index: 0,
  text: "Selected words",
  color: "yellow",
  rects: [{ left: 0, top: 0, width: 1, height: 1 }],
  coordinate_space: "page_normalized_top_left_v1",
};
const historical = (patch: Partial<PdfAnnotationInput> = {}) => ({
  ...parsePdfAnnotationInput(input),
  ...patch,
  id: 7,
  user_id: "a",
  client_id: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  deleted_at: null,
  status: "saved",
});
const native: PdfAnnotationInput = {
  ...input,
  coordinate_space: "pdf_user_space_v1",
  page_box: "cropBox",
  page_x: 0,
  page_y: 0,
  page_width: 200,
  page_height: 400,
  page_user_unit: 1,
  page_rotation: 0,
  pdf_quad_points: [
    { x1: 20, y1: 360, x2: 70, y2: 360, x3: 20, y3: 280, x4: 70, y4: 280 },
  ],
};

describe("PDF annotation creation versus historical reads", () => {
  it("preserves original historical text above both new-create text and envelope limits", () => {
    const row = historical({ text: `  ${"x".repeat(160_000)}  ` });
    expect(parsePdfAnnotation(row)).toEqual(row);
    expect(() => parsePdfAnnotationInput(row)).toThrow(
      "Invalid PDF annotation",
    );
    expect(
      parsePdfAnnotationInput({ ...input, text: "  Selected words  " }).text,
    ).toBe("Selected words");
  });

  it("retains a long historical exact selector without applying the new-create cap", () => {
    const text = "x".repeat(5000);
    const row = historical({
      text,
      selector: { kind: "pdf-text-range", exact: text },
    });
    expect(parsePdfAnnotation(row).selector?.exact).toBe(text);
    expect(() => parsePdfAnnotationInput(row)).toThrow(
      "Invalid PDF annotation",
    );
  });

  it("preserves all historical rectangles and quads but rejects the same new-create geometry", () => {
    const row = historical({
      ...native,
      rects: Array.from({ length: 257 }, () => ({ ...input.rects[0] })),
      pdf_quad_points: Array.from({ length: 257 }, () => ({
        ...native.pdf_quad_points![0],
      })),
    });
    expect(parsePdfAnnotation(row)).toEqual(row);
    expect(() =>
      parsePdfAnnotationInput({ ...row, rects: input.rects }),
    ).toThrow("Invalid PDF annotation");
    expect(() =>
      parsePdfAnnotationInput({
        ...row,
        pdf_quad_points: native.pdf_quad_points,
      }),
    ).toThrow("Invalid PDF annotation");
    expect(
      parsePdfAnnotationInput({
        ...input,
        text: "x".repeat(4096),
        rects: Array.from({ length: 256 }, () => ({ ...input.rects[0] })),
      }).rects,
    ).toHaveLength(256);
    expect(() =>
      parsePdfAnnotationInput({ ...input, text: "x".repeat(4097) }),
    ).toThrow("Invalid PDF annotation");
  });

  it("accepts exactly the retained 1MiB UTF-8 record budget and rejects one more byte with a fixed capacity error", () => {
    const row = historical({ text: "x" });
    const overhead = utf8ByteLength(JSON.stringify(row)) - 1;
    row.text = "x".repeat(LOCAL_DATA_LIMITS.recordBytes - overhead);
    expect(utf8ByteLength(JSON.stringify(row))).toBe(
      LOCAL_DATA_LIMITS.recordBytes,
    );
    expect(parsePdfAnnotation(row).text).toBe(row.text);
    row.text += "x";
    expect(() => parsePdfAnnotation(row)).toThrow(
      expect.objectContaining({ code: "capacity", message: "capacity" }),
    );
    expect(() =>
      parsePdfAnnotation(historical({ text: "😀".repeat(300_000) })),
    ).toThrow(
      expect.objectContaining({ code: "capacity", message: "capacity" }),
    );
  });

  it("keeps the retained 20,000-element array limit without silently dropping geometry", () => {
    const row = historical({
      rects: Array.from({ length: 20_000 }, () => ({ ...input.rects[0] })),
    });
    expect(parsePdfAnnotation(row).rects).toEqual(row.rects);
    row.rects.push({ ...input.rects[0] });
    expect(() => parsePdfAnnotation(row)).toThrow(
      expect.objectContaining({ code: "capacity", message: "capacity" }),
    );
    const quads = historical({
      ...native,
      pdf_quad_points: Array.from({ length: 20_001 }, () => ({
        ...native.pdf_quad_points![0],
      })),
    });
    expect(() => parsePdfAnnotation(quads)).toThrow(
      expect.objectContaining({ code: "capacity", message: "capacity" }),
    );
  });

  it.each([
    { source_id: "pdf:book:1" },
    { document_revision: `sha256:${"b".repeat(63)}` },
    { page_index: -1 },
    { rects: [{ left: 0.9, top: 0, width: 0.2, height: 1 }] },
    { color: "red" },
    { selector: { kind: "pdf-text-range", exact: "Different words" } },
    {
      selector: {
        kind: "pdf-text-range",
        exact: input.text,
        start_offset: 2,
        end_offset: 1,
      },
    },
    {
      selector: {
        kind: "pdf-text-range",
        exact: input.text,
        prefix: "x".repeat(257),
      },
    },
  ])(
    "retains document, normalized geometry and selector validation for both parsers: %j",
    (patch) => {
      expect(() => parsePdfAnnotationInput({ ...input, ...patch })).toThrow(
        "Invalid PDF annotation",
      );
      expect(() => parsePdfAnnotation({ ...historical(), ...patch })).toThrow(
        "Invalid PDF annotation",
      );
    },
  );

  it.each([
    { page_user_unit: null },
    { page_rotation: 45 },
    { page_width: 0 },
    { page_user_unit: 75001 },
    {
      pdf_quad_points: [
        { x1: 20, y1: 20, x2: 20, y2: 20, x3: 20, y3: 20, x4: 20, y4: 20 },
      ],
    },
    {
      pdf_quad_points: [
        {
          x1: 500,
          y1: 360,
          x2: 550,
          y2: 360,
          x3: 500,
          y3: 280,
          x4: 550,
          y4: 280,
        },
      ],
    },
  ])(
    "retains native page geometry validation for both parsers: %j",
    (patch) => {
      expect(() => parsePdfAnnotationInput({ ...native, ...patch })).toThrow(
        "Invalid PDF annotation",
      );
      expect(() =>
        parsePdfAnnotation({ ...historical(native), ...patch }),
      ).toThrow("Invalid PDF annotation");
    },
  );

  it("keeps numeric legacy IDs and original text on explicit tombstones", () => {
    const row = {
      ...historical({ text: "  Selected words  " }),
      deleted_at: "2026-01-02T00:00:00Z",
    };
    expect(parsePdfAnnotation(row)).toEqual(row);
    expect(() => parsePdfAnnotation({ ...row, id: "7" })).toThrow(
      "Invalid PDF annotation",
    );
  });
});
