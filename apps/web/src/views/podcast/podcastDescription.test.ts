// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { podcastDescriptionText } from "./podcastDescription";

describe("podcastDescriptionText", () => {
  it("keeps ordinary text and literal comparisons", () => {
    expect(podcastDescriptionText("  2 < 3 and 5 > 4.  ")).toBe(
      "2 < 3 and 5 > 4.",
    );
    expect(podcastDescriptionText(null)).toBe("");
  });

  it("separates RSS paragraphs, breaks and list items without exposing tags", () => {
    expect(
      podcastDescriptionText(
        "<p>Learn <strong>English</strong>.</p><p>Listen<br>again.</p><ul><li>First</li><li>Second</li></ul>",
      ),
    ).toBe("Learn English. Listen again. First Second");
  });

  it("decodes named and numeric entities only once", () => {
    expect(
      podcastDescriptionText(
        "Tom &amp; Jerry&nbsp;&#8212; &#x4F60;&#x597D; &lt;b&gt;",
      ),
    ).toBe("Tom & Jerry — 你好 <b>");
  });

  it("never inserts executable, navigable or resource-loading publisher nodes", () => {
    const before = document.body.innerHTML;
    expect(
      podcastDescriptionText(
        '<script>throw new Error("publisher")</script><style>body{display:none}</style><iframe src="https://publisher.invalid"></iframe><img src="https://publisher.invalid/image" onerror="throw 1"><a href="javascript:throw 1">Useful text</a><template>Hidden</template>',
      ),
    ).toBe("Useful text");
    expect(document.body.innerHTML).toBe(before);
  });

  it("handles incomplete markup as text content", () => {
    expect(podcastDescriptionText("<p>First<p>Second <strong>third")).toBe(
      "First Second third",
    );
  });
});
