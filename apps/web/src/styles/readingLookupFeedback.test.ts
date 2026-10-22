import { readFileSync } from "node:fs";
import postcss from "postcss";
import { expect, it } from "vitest";

it("does not add or deepen lookup backgrounds on hover, focus, or press", () => {
  const stylesheet = postcss.parse(
    readFileSync(new URL("../index.css", import.meta.url), "utf8"),
  );
  const feedback: string[] = [];

  stylesheet.walkRules((rule) => {
    if (
      !/\.(?:reading-word|study-highlight-(?:warm|emphasized))\b/.test(
        rule.selector,
      ) ||
      !/:(?:hover|active|focus(?:-visible|-within)?)\b/.test(rule.selector)
    ) {
      return;
    }

    rule.walkDecls(/^background(?:-|$)/, (declaration) => {
      feedback.push(`${rule.selector}: ${declaration.prop}`);
    });
  });

  expect(feedback).toEqual([]);
});
