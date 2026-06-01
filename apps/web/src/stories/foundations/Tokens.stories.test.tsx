import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import tokensMeta, {
  ColorOverview,
  ComponentColors,
  PrimitivePalette,
  SemanticColors,
} from "./Tokens.stories";

describe("Tokens stories", () => {
  it("matches the V2 Foundations/Tokens Storybook IA", () => {
    expect(tokensMeta.title).toBe("Foundations/Tokens");
    expect(ColorOverview).toBeDefined();
    expect(PrimitivePalette).toBeDefined();
    expect(SemanticColors).toBeDefined();
    expect(ComponentColors).toBeDefined();
  });

  it("keeps engineering artifacts out of the foundations color overview", () => {
    const renderStory = ColorOverview.render;

    if (!renderStory) {
      throw new Error("ColorOverview story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    const primitiveIndex = html.indexOf("Base palette values");
    const semanticIndex = html.indexOf("Product-facing color roles");
    const componentIndex = html.indexOf("Reusable component color decisions");
    const engineeringIndex = html.indexOf("Platform implementation helper colors");

    expect(primitiveIndex).toBeGreaterThanOrEqual(0);
    expect(semanticIndex).toBeGreaterThanOrEqual(0);
    expect(componentIndex).toBeGreaterThanOrEqual(0);
    expect(engineeringIndex).toBe(-1);
  });

  it("wraps long color token labels to avoid overlapping cards", () => {
    const renderStory = ColorOverview.render;

    if (!renderStory) {
      throw new Error("ColorOverview story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    expect(html).toContain("font-mono text-xs text-text-primary break-all");
    expect(html).toContain("font-mono text-[11px] text-text-muted break-all");
  });

  it("groups color tokens into readable subgroups and ramps", () => {
    const renderStory = ColorOverview.render;

    if (!renderStory) {
      throw new Error("ColorOverview story is missing a render function");
    }

    const html = renderToString(renderStory(tokensMeta, {} as never) as ReactElement);

    expect(html).toContain("Core");
    expect(html).toContain("Neutral Ramp");
    expect(html).not.toContain("Slate Ramp");
    expect(html).toContain("Text");
    expect(html).toContain("Surface");
    expect(html).toContain("Action");
    expect(html).toContain("Status");
    expect(html).toContain("Learning");
    expect(html).toContain("Data");
    expect(html).not.toMatch(/<h4[^>]*>Background<\/h4>/);
    expect(html).not.toMatch(/<h4[^>]*>Semantic Status<\/h4>/);
    expect(html).toContain("aria-label=\"color.neutral ramp\"");
    expect(html).not.toContain("aria-label=\"color.palette.slate ramp\"");
  });

  it("renders semantic and component colors as separate decision surfaces", () => {
    const renderSemanticStory = SemanticColors.render;
    const renderComponentStory = ComponentColors.render;

    if (!renderSemanticStory || !renderComponentStory) {
      throw new Error("V2 color decision stories are missing render functions");
    }

    const semanticHtml = renderToString(
      renderSemanticStory(tokensMeta, {} as never) as ReactElement,
    );
    const componentHtml = renderToString(
      renderComponentStory(tokensMeta, {} as never) as ReactElement,
    );

    expect(semanticHtml).toContain("Semantic Colors");
    expect(componentHtml).toContain("Component Colors");
    expect(componentHtml).toContain("component.button.primary.bg");
  });

  it("renders engineering token outputs under the Engineering IA", async () => {
    const engineeringStories = await import("../engineering/TokenOutputs.stories");

    expect(engineeringStories.default.title).toBe("Engineering/Token Outputs");
    expect(engineeringStories.NativeWindFallbackAliases).toBeDefined();
    expect(engineeringStories.RnSurfaceStyles).toBeDefined();
    expect(engineeringStories.RnStatusStyles).toBeDefined();
    expect(engineeringStories.AllGeneratedArtifacts).toBeDefined();
  });

  it("renders engineering token outputs as a separate documentation surface", async () => {
    const engineeringStories = await import("../engineering/TokenOutputs.stories");
    const renderStory = engineeringStories.NativeWindFallbackAliases.render;

    if (!renderStory) {
      throw new Error("NativeWindFallbackAliases story is missing a render function");
    }

    const html = renderToString(
      renderStory(engineeringStories.default, {} as never) as ReactElement,
    );

    expect(html).toContain("NativeWind Fallback Aliases");
    expect(html).toContain("engineering.nativeWindFallbacks");
  });

  it("renders non-primitive generated token values as readable text", async () => {
    const engineeringStories = await import("../engineering/TokenOutputs.stories");
    const renderStory = engineeringStories.AllGeneratedArtifacts.render;

    if (!renderStory) {
      throw new Error("AllGeneratedArtifacts story is missing a render function");
    }

    expect(() => {
      renderToString(
        renderStory(engineeringStories.default, {} as never) as ReactElement,
      );
    }).not.toThrow();
  });
});
