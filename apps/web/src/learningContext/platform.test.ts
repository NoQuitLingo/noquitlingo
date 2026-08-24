// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";

import { getLearningContextPlatform } from "./platform";

describe("getLearningContextPlatform", () => {
  afterEach(() => {
    delete window.lumoraDesktop;
  });

  it("distinguishes the Desktop shell from a normal browser", () => {
    delete window.lumoraDesktop;
    expect(getLearningContextPlatform()).toBe("web");

    window.lumoraDesktop = { platform: "win32" };
    expect(getLearningContextPlatform()).toBe("desktop");
  });
});
