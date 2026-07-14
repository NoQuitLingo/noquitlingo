// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TextContentRenderer } from "./TextContentRenderer";
import type { ContentBundle } from "../types";

beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TextContentRenderer lists", () => {
  it("renders ordered list metadata without losing sentence interactions", () => {
    const bundle: ContentBundle = {
      id: "epub:list-demo:1",
      source_type: "epub",
      title: "List demo",
      blocks: [
        {
          type: "paragraph",
          sentences: ["A nested ordered item."],
          list_kind: "ordered",
          list_level: 1,
          list_index: 3,
        },
      ],
    };

    render(<>{new TextContentRenderer().render({ bundle })}</>);

    const marker = screen.getByText("3.");
    const item = marker.closest("[data-list-kind='ordered']");
    if (!item) throw new Error("Expected ordered list item wrapper");
    expect(item).toHaveTextContent("3.");
    expect(item).toHaveTextContent("A nested ordered item.");
    expect(item).toHaveAttribute("data-list-level", "1");
    expect(item.querySelector("[data-sentence-idx='0']")).not.toBeNull();
    expect(item).toHaveClass("mb-1");
    expect(item.querySelector("[data-sentence-idx='0'] p")).toHaveClass("mb-1");
  });
});
