import type { I18nRuntime } from "@lumoralingo/i18n";
import { createTestI18nRuntime } from "@lumoralingo/i18n/testing";
import { beforeAll, describe, expect, it } from "vitest";

import { buildSourceModes as buildSourceModesBase } from "./sourceModes";

let runtime: I18nRuntime;
const t: I18nRuntime["t"] = (id, values) => runtime.t(id, values);

beforeAll(async () => {
  runtime = await createTestI18nRuntime("en-US");
});

const buildSourceModes = (
  input: Omit<Parameters<typeof buildSourceModesBase>[0], "t">,
) => buildSourceModesBase({ ...input, t });

describe("buildSourceModes", () => {
  it("resumes an unfinished reading chapter when no sentence-study session exists", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "epub:economics-101",
        sourceType: "epub",
        itemId: "economics-101",
        collectionId: "reading",
        title: "Economics 101",
        subtitle: "Local EPUB Library",
        summary: "A local EPUB",
        stat: "9 chapters active",
        coverGlyph: "EC",
        coverTone: "nav-card-tone-0",
      },
      epubDetails: {
        "economics-101": {
          loading: false,
          resumeSourceId: "epub:economics-101:5",
          resumeStudySourceId: null,
          hasSentenceStudyUnits: true,
          chapterCount: 67,
          studiedCount: 9,
        },
      },
    });

    expect(modes).toContainEqual(
      expect.objectContaining({
        id: "resume-last",
        path: "/reading?source_id=epub%3Aeconomics-101%3A5",
      }),
    );
  });

  it("does not offer EPUB study modes for failed source cards", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "epub:1:local-book-drm",
        sourceType: "epub",
        itemId: "local-book-drm",
        collectionId: "reading",
        title: "DRM Book",
        subtitle: "Local EPUB Library",
        summary: "AZW3 DRM blocked. Import a DRM-free EPUB instead.",
        stat: "DRM blocked",
        coverGlyph: "DR",
        coverTone: "nav-card-tone-0",
        isProblem: true,
      },
      epubDetails: {},
    });

    expect(modes).toEqual([]);
  });

  it("retains the selected audiobook content plane in both listening modes", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "audiobook:local:device-book",
        sourceType: "audiobook",
        itemId: "device-book",
        collectionId: "audiobook",
        title: "Device Book",
        subtitle: "This computer",
        summary: "Local audiobook",
        stat: "2 tracks",
        coverGlyph: "DB",
        coverTone: "nav-card-tone-0",
        audiobookOrigin: "local",
        audiobookAvailability: ["local"],
      },
      epubDetails: {},
    });

    expect(modes.map((mode) => mode.path)).toEqual([
      "/audiobook/device-book?origin=local",
      "/player/audiobook/device-book?origin=local",
    ]);
  });

  it("treats legacy audiobook source-summary cards as remote", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "audiobook:cloud-book",
        sourceType: "audiobook",
        itemId: "cloud-book",
        collectionId: "audiobook",
        title: "Cloud Book",
        subtitle: "Remote library",
        summary: "Remote audiobook",
        stat: "Ready",
        coverGlyph: "CB",
        coverTone: "nav-card-tone-0",
      },
      epubDetails: {},
    });

    expect(modes.map((mode) => mode.path)).toEqual([
      "/audiobook/cloud-book?origin=remote",
      "/player/audiobook/cloud-book?origin=remote",
    ]);
  });

  it("opens PDF source cards in the fixed-layout PDF reader", () => {
    const modes = buildSourceModes({
      activeSource: {
        id: "pdf:book-pdf:0",
        sourceType: "pdf",
        itemId: "book-pdf",
        collectionId: "reading",
        title: "Book PDF",
        subtitle: "Local PDF Library",
        summary: "A fixed-layout PDF",
        stat: "12 pages",
        coverGlyph: "BP",
        coverTone: "nav-card-tone-0",
      },
      epubDetails: {},
    });

    expect(modes).toEqual([
      expect.objectContaining({
        id: "pdf-reading",
        title: "PDF Reading",
        path: "/pdf/book-pdf",
      }),
    ]);
  });
});
