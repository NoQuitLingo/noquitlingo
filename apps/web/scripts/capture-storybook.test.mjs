import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildStoryUrl,
  parseArgs,
  parseViewport,
  prepareOutputDirectory,
  readPngMetadata,
  selectStoryEntries,
} from "./capture-storybook.mjs";
import {
  getStoryGroup,
  listStoryGroups,
  normalizeGroupPath,
  sanitizeStoryId,
  formatStoryEntries,
} from "../../../scripts/storybook-groups.mjs";

function pngBuffer(width, height) {
  const buffer = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

describe("capture-storybook web runner", () => {
  it("parses cross-platform capture options and ignores pnpm's separator", () => {
    expect(
      parseArgs([
        "--",
        "--viewport",
        "390x844",
        "--viewport-only",
        "--story-prefix",
        "patterns-web-reading-",
        "--story-id",
        "patterns-web-reading--focused",
        "--group",
        "Patterns/Web/Reading",
        "--group",
        "Foundations",
        "--limit",
        "3",
      ]),
    ).toMatchObject({
      viewport: "390x844",
      fullPage: false,
      storyPrefix: "patterns-web-reading-",
      storyIds: ["patterns-web-reading--focused"],
      groups: ["Patterns/Web/Reading", "Foundations"],
      limit: 3,
    });
  });

  it("supports named and explicit viewport dimensions", () => {
    expect(parseViewport("desktop")).toEqual({
      width: 1440,
      height: 1024,
      name: "desktop",
    });
    expect(parseViewport("mobile")).toEqual({
      width: 390,
      height: 844,
      name: "mobile",
    });
    expect(parseViewport("800x600")).toEqual({
      width: 800,
      height: 600,
      name: "800x600",
    });
    expect(() => parseViewport("phone")).toThrow(/Unknown viewport/);
  });

  it("parses group listing output mode", () => {
    expect(parseArgs(["--list-groups", "--json"])).toMatchObject({
      listGroups: true,
      jsonOutput: true,
    });
  });

  it("selects stories deterministically and includes docs only on request", () => {
    const index = {
      entries: {
        docs: { id: "patterns-web-reading--docs", type: "docs" },
        second: { id: "patterns-web-reading--second", type: "story" },
        first: { id: "patterns-web-reading--first", type: "story" },
        other: { id: "components-web-button--default", type: "story" },
      },
    };

    expect(
      selectStoryEntries(index, { storyPrefix: "patterns-web-reading-" }),
    ).toEqual([index.entries.first, index.entries.second]);
    expect(selectStoryEntries(index, { includeDocs: true, limit: 2 })).toEqual([
      index.entries.other,
      index.entries.docs,
    ]);
  });

  it("can narrow a group selection to exact story IDs", () => {
    const index = {
      entries: {
        first: {
          id: "patterns-web-reading--first",
          type: "story",
          title: "Patterns/Web/Reading",
        },
        second: {
          id: "patterns-web-reading--second",
          type: "story",
          title: "Patterns/Web/Reading",
        },
      },
    };

    expect(
      selectStoryEntries(index, {
        groups: ["Patterns/Web/Reading"],
        storyIds: ["patterns-web-reading--second"],
      }),
    ).toEqual([index.entries.second]);
    expect(() =>
      selectStoryEntries(index, { storyIds: ["missing-story"] }),
    ).toThrow(/Unknown Storybook story IDs: missing-story/);
  });

  it("selects a title group and all of its descendant groups", () => {
    const index = {
      entries: {
        parent: {
          id: "patterns-web-reading--parent",
          type: "story",
          title: "Patterns/Web/Reading",
        },
        child: {
          id: "patterns-web-reading--child",
          type: "story",
          title: "Patterns/Web/Reading/Review",
        },
        sibling: {
          id: "patterns-web-reading--sibling",
          type: "story",
          title: "Patterns/Web/Podcast",
        },
      },
    };

    expect(
      selectStoryEntries(index, { groups: ["Patterns\\Web\\Reading"] }),
    ).toEqual([index.entries.child, index.entries.parent]);
  });

  it("lists deterministic story and docs counts for title groups", () => {
    expect(
      listStoryGroups(
        [
          { id: "b", type: "story", title: "Patterns/Web/Reading" },
          { id: "a", type: "story", title: "Patterns/Web/Reading" },
          { id: "docs", type: "docs", title: "Patterns/Web/Reading" },
          { id: "foundation", type: "story", title: "Foundations" },
        ],
        { includeDocs: true },
      ),
    ).toEqual([
      { path: "Foundations", stories: 1, docs: 0, total: 1 },
      { path: "Patterns", stories: 2, docs: 1, total: 3 },
      { path: "Patterns/Web", stories: 2, docs: 1, total: 3 },
      { path: "Patterns/Web/Reading", stories: 2, docs: 1, total: 3 },
    ]);
  });

  it("normalizes group fallback fields and artifact-safe story IDs", () => {
    expect(normalizeGroupPath("\\Patterns\\\\Web\\Reading\\")).toBe(
      "Patterns/Web/Reading",
    );
    expect(
      getStoryGroup({ title: "  ", group: "Patterns\\Web\\Reading" }),
    ).toBe("Patterns/Web/Reading");
    expect(sanitizeStoryId("a:b/c?.png")).toBe("a_b_c_.png");
    expect(sanitizeStoryId("CON")).toBe("_CON");
  });

  it("formats a stable, machine-readable story listing", () => {
    const entries = [
      {
        id: "components-web-button--default",
        title: "Components/Web/Button",
        name: "Default",
        type: "story",
      },
    ];
    expect(formatStoryEntries(entries)).toBe(
      "components-web-button--default\tComponents/Web/Button\tDefault\tstory\n",
    );
    expect(JSON.parse(formatStoryEntries(entries, { json: true }))).toEqual([
      {
        id: "components-web-button--default",
        title: "Components/Web/Button",
        name: "Default",
        type: "story",
      },
    ]);
  });

  it("builds structured iframe URLs without shell interpolation", () => {
    const url = new URL(
      buildStoryUrl("http://127.0.0.1:6007", {
        id: "patterns-web-reading--default",
        type: "story",
      }),
    );
    expect(url.pathname).toBe("/iframe.html");
    expect(url.searchParams.get("id")).toBe("patterns-web-reading--default");
    expect(url.searchParams.get("viewMode")).toBe("story");
  });

  it("validates PNG signatures and dimensions", () => {
    expect(readPngMetadata(pngBuffer(390, 844))).toEqual({
      bytes: 24,
      width: 390,
      height: 844,
    });
    expect(() => readPngMetadata(Buffer.from("not a png"))).toThrow(
      /valid PNG/,
    );
  });

  it("refuses a non-empty output directory", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "noquitlingo-web-storybook-test-"),
    );
    try {
      await fs.writeFile(path.join(outputRoot, "stale.png"), "stale");
      await expect(prepareOutputDirectory(outputRoot)).rejects.toThrow(
        /not empty/,
      );
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });
});
