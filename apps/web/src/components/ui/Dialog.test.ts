import { describe, expect, it } from "vitest";

import { DIALOG_ROOT_Z_INDEX } from "./Dialog";
import { READING_REVIEW_PANEL_Z_INDEX } from "../reading/reviewState";

describe("Dialog layering", () => {
  it("renders above the reading review overlay by default", () => {
    expect(DIALOG_ROOT_Z_INDEX).toBeGreaterThan(READING_REVIEW_PANEL_Z_INDEX);
  });
});
