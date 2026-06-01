import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import tokensMeta, { Colors, OtherGeneratedTokens } from "./Tokens.stories";

describe("Tokens stories", () => {
  it("orders source color layers before generated component aliases", () => {
    const renderStory = Colors.render;

    if (!renderStory) {
      throw new Error("Colors story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    const primitiveIndex = html.indexOf("Base palette values");
    const semanticIndex = html.indexOf("Product-facing color roles");
    const componentIndex = html.indexOf("Generated component and NativeWind");

    expect(primitiveIndex).toBeGreaterThanOrEqual(0);
    expect(semanticIndex).toBeGreaterThanOrEqual(0);
    expect(componentIndex).toBeGreaterThanOrEqual(0);
    expect(primitiveIndex).toBeLessThan(componentIndex);
    expect(semanticIndex).toBeLessThan(componentIndex);
  });

  it("wraps long color token labels to avoid overlapping cards", () => {
    const renderStory = Colors.render;

    if (!renderStory) {
      throw new Error("Colors story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    expect(html).toContain("font-mono text-xs text-text-primary break-all");
    expect(html).toContain("font-mono text-[11px] text-text-muted break-all");
  });

  it("groups color tokens into readable subgroups and ramps", () => {
    const renderStory = Colors.render;

    if (!renderStory) {
      throw new Error("Colors story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    expect(html).toContain("Core");
    expect(html).toContain("Neutral Ramp");
    expect(html).toContain("Slate Ramp");
    expect(html).toContain("Text");
    expect(html).toContain("Background");
    expect(html).toContain("Semantic Status");
    expect(html).toContain("aria-label=\"color.neutral ramp\"");
    expect(html).toContain("aria-label=\"color.palette.slate ramp\"");
  });

  it("shows an explicit affordance for the collapsed component alias group", () => {
    const renderStory = Colors.render;

    if (!renderStory) {
      throw new Error("Colors story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    expect(html).toContain("Click to expand generated fallback aliases");
  });

  it("renders non-primitive generated token values as readable text", () => {
    const renderStory = OtherGeneratedTokens.render;

    if (!renderStory) {
      throw new Error("OtherGeneratedTokens story is missing a render function");
    }

    expect(() => {
      renderToString(renderStory(tokensMeta, {} as never) as ReactElement);
    }).not.toThrow();
  });
});
