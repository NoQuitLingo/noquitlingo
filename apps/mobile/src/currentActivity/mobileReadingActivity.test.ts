import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { afterEach, describe, expect, it } from "vitest";

import {
  recordMobileReadingAssistanceActivity,
  recordMobileReadingLookupActivity,
} from "./mobileReadingActivity";

const activityProbe = createCurrentActivityTestProbe();
const resource = {
  type: "article",
  id: "article-1",
  title: "Test article",
};

describe("mobile Reading activity boundary", () => {
  afterEach(() => activityProbe.clear());

  it("publishes bounded lookup and assistance facts from accepted handlers", () => {
    recordMobileReadingLookupActivity({
      sourceId: "mobile:reading",
      resource,
      term: "context",
      sentenceIndex: 2,
      sentence: "A bounded sentence.",
      keyWord: "context",
    });
    recordMobileReadingAssistanceActivity({
      sourceId: "mobile:reading",
      resource,
      sentenceIndex: 2,
      stage: 1,
      trigger: "inspector_opened",
    });

    expect(activityProbe.getContext().recent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "reading.lookup_opened.v1",
          domain: "reading",
          payload: expect.objectContaining({
            term: "context",
            sentenceIndex: 2,
          }),
        }),
        expect.objectContaining({
          type: "reading.assistance_requested.v1",
          domain: "reading",
          payload: expect.objectContaining({
            stage: 1,
            trigger: "inspector_opened",
          }),
        }),
      ]),
    );
  });
});
