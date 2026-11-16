// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  it("keeps source paragraph sentences inline without repeating its indent", () => {
    const bundle: ContentBundle = {
      id: "epub:source-layout:1",
      source_type: "epub",
      title: "Source indentation",
      blocks: [
        {
          type: "paragraph",
          sentences: ["First.", "Second."],
          first_line_indent_em: 2,
        },
        { type: "paragraph", sentences: ["Legacy."] },
      ],
    };
    const { container } = render(
      <>{new TextContentRenderer().render({ bundle })}</>,
    );
    const sentences = Array.from(
      container.querySelectorAll<HTMLElement>("[data-sentence-idx]"),
    );
    expect(sentences[0].parentElement!.style.textIndent).toContain("2em");
    expect(["0", "0px"]).toContain(sentences[1].style.textIndent);
    expect(sentences[2].style.textIndent).toBe("");
    expect(container.querySelector("[data-sentence-idx] p")).toBeNull();
  });

  it("explains an empty chapter instead of rendering a blank surface", () => {
    const bundle: ContentBundle = {
      id: "epub:empty:1",
      source_type: "epub",
      title: "Empty chapter",
      blocks: [],
    };

    render(<>{new TextContentRenderer().render({ bundle })}</>);

    expect(screen.getByRole("status")).toHaveTextContent(
      "No readable text found",
    );
    expect(screen.getByText(/Choose another chapter/i)).toBeVisible();
  });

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
    expect(item.querySelector("[data-sentence-idx='0'] p")).toBeNull();
  });

  it("queries only visible highlights in highlighted lookup scope", () => {
    const text = "This opaque rule was a big deal.";
    const onWordClick = vi.fn();
    const bundle: ContentBundle = {
      id: "epub:review-demo:1",
      source_type: "epub",
      title: "Review demo",
      blocks: [{ type: "paragraph", sentences: [text] }],
    };

    render(
      <>
        {new TextContentRenderer().render({
          bundle,
          interactiveLookupScope: "highlighted",
          studyWordSet: new Set(["opaque"]),
          getCollocations: () => [
            {
              text: "big deal",
              key_word: "deal",
              start_word_idx: 5,
              end_word_idx: 6,
            },
          ],
          onWordClick,
        })}
      </>,
    );

    fireEvent.click(screen.getByText("This"));
    expect(onWordClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("opaque"));
    fireEvent.click(screen.getByText("big deal"));

    expect(onWordClick).toHaveBeenNthCalledWith(1, "opaque", text, undefined);
    expect(onWordClick).toHaveBeenNthCalledWith(2, "big deal", text, "deal");
  });
});
