import { describe, expect, it } from "vitest";
import {
  assertSecurePodcastAudioUrl,
  InsecurePodcastAudioError,
  isInsecurePodcastAudioError,
} from "./podcastMedia";
import { getActionFailureFeedback } from "./utils/actionFailureFeedback";

describe("public podcast audio policy", () => {
  it("admits HTTPS and rejects HTTP with a stable, nonrecoverable reason", () => {
    expect(() =>
      assertSecurePodcastAudioUrl("https://media.example/audio"),
    ).not.toThrow();
    expect(() =>
      assertSecurePodcastAudioUrl("http://media.example/audio"),
    ).toThrow(InsecurePodcastAudioError);
    expect(() => assertSecurePodcastAudioUrl("file:///audio")).toThrow();
  });

  it.each([
    new InsecurePodcastAudioError(),
    { details: { error: "podcast.audio.insecure" } },
    { errorCode: "insecure_audio_source" },
    { errorCodeName: "ERROR_CODE_IO_CLEARTEXT_NOT_PERMITTED" },
    { cause: { code: -1022 } },
  ])(
    "recognizes positive transport evidence and selects safe localized feedback: %o",
    (error) => {
      expect(isInsecurePodcastAudioError(error)).toBe(true);
      const feedback = getActionFailureFeedback(error, {
        title: "Failed",
        message: "Try again later.",
      });
      expect(feedback.titleDescriptor).toEqual({
        id: "podcast:audioSecurity.title",
      });
      expect(feedback.messageDescriptor).toEqual({
        id: "podcast:audioSecurity.message",
      });
    },
  );

  it.each([
    new TypeError("Failed to fetch"),
    { code: 4, message: "MediaError: HTTP or CORS failed" },
    { status: 422 },
    "insecure_audio_source",
  ])(
    "does not infer a protocol reason from ambiguous failures: %o",
    (error) => {
      expect(isInsecurePodcastAudioError(error)).toBe(false);
    },
  );
});
