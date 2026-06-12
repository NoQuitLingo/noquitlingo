import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ReviewModeNavigator } from "./ReviewModeNavigator";
import { mergeReviewWorkspaceData } from "./workspaceData";

describe("ReviewModeNavigator", () => {
  it("renders the three modes with honest due counts", () => {
    const data = mergeReviewWorkspaceData({
      sentence: { dueCount: 12, items: [] },
      reading: { dueCount: 0, totalCount: 15, items: [] },
      podcast: { dueCount: 5, totalCount: 5, items: [] },
    });

    const html = renderToString(
      <MemoryRouter>
        <ReviewModeNavigator activeMode="sentence" data={data} />
      </MemoryRouter>,
    );

    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).toContain("12 due");
    expect(html).toContain("0 due");
    expect(html).toContain("5 due");
    expect(html).toContain("/review?tab=reading");
    expect(html).not.toContain("12 of 20");
  });
});
