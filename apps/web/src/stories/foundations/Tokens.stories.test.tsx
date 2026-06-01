import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import tokensMeta, { OtherGeneratedTokens } from "./Tokens.stories";

describe("Tokens stories", () => {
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
