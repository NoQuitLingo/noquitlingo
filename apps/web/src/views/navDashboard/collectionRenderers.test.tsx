import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  audiobookCollectionRenderer,
  visualReadingCollectionRenderer,
} from "./collectionRenderers";
import type { SourceCard } from "./types";

const makeSource = (sourceType: SourceCard["sourceType"]): SourceCard => ({
  id: `${sourceType}:source-1`,
  sourceType,
  itemId: "source-1",
  collectionId: sourceType === "comic" ? "visual-reading" : "audiobook",
  title: "Source One",
  subtitle: "Local source",
  summary: "Ready",
  stat: "Ready",
  coverGlyph: "SO",
  coverTone: "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
});

describe("collection renderers", () => {
  it.each([
    ["audiobook", audiobookCollectionRenderer, makeSource("audiobook")],
    ["visual reading", visualReadingCollectionRenderer, makeSource("comic")],
  ])("keeps %s source cards on the default book-cover aspect", (_name, renderer, source) => {
    const card = renderer.renderSourceCard?.({ source });

    expect(card).toBeTruthy();
    const html = renderToStaticMarkup(<>{card}</>);

    expect(html).toContain("aspect-[2/3]");
    expect(html).not.toContain("aspect-square");
    expect(html).not.toContain("aspect-[4/3]");
  });
});
