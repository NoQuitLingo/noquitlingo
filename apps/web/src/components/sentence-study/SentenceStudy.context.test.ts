import { describe, expect, it } from "vitest";

import {
  createSentenceStudyLookupContextEvent,
  createSentenceStudyResponseContextEvent,
} from "./SentenceStudy";

const resource = {
  type: "article",
  id: "epub:context-book:3",
  title: "Context Chapter",
} as const;

describe("SentenceStudy Context adapters", () => {
  it("maps lookup and learner response actions to domain events", () => {
    expect(
      createSentenceStudyLookupContextEvent({
        resource,
        sentenceIndex: 4,
        sentence: "The inner light began to glow.",
        term: "glow",
      }),
    ).toMatchObject({
      type: "sentence_study.lookup.v1",
      sourceId: "web:sentence-study",
      payload: { sentenceIndex: 4, term: "glow" },
    });

    expect(
      createSentenceStudyResponseContextEvent({
        resource,
        sentenceIndex: 4,
        sentence: "The inner light began to glow.",
        response: "still_unclear",
        helpStage: 2,
        advances: false,
      }),
    ).toMatchObject({
      type: "sentence_study.response.v1",
      sourceId: "web:sentence-study",
      payload: {
        sentenceIndex: 4,
        response: "still_unclear",
        helpStage: 2,
        advances: false,
      },
    });
  });
});
