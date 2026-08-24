import { describe, expect, it } from "vitest";

import { createVoicePracticeResponseContextEvent } from "./VoicePracticeInterface";

describe("VoicePracticeInterface Context adapter", () => {
  it("records the learner intention after a voice practice response", () => {
    expect(
      createVoicePracticeResponseContextEvent({
        resource: {
          type: "voice_practice",
          id: "dictionary",
          title: "Vocabulary practice",
        },
        intention: "huh",
        step: "original",
        prompt: "The first light appeared over the horizon.",
        sourceWord: "horizon",
      }),
    ).toMatchObject({
      type: "voice.practice_response.v1",
      sourceId: "web:voice-practice",
      payload: {
        intention: "huh",
        step: "original",
        sourceWord: "horizon",
      },
    });
  });
});
