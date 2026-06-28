import { expect } from "vitest";
import type {
  LearningContextSnapshot,
  MediaLearningContextFocus,
  NavLearningContextFocus,
  ReadingLearningContextFocus,
} from "@lumoralingo/shared";

const FORBIDDEN_SUBSTRINGS = [
  "authorization",
  "access_token",
  "refresh_token",
  "cookie",
  "password",
  "secret",
  "full_text",
  "fulltext",
  "full_transcript",
  "fulltranscript",
  "rawhtml",
  "raw_html",
  "rawapiresponse",
  "base64",
  "binary",
  "blob",
  "imagedata",
  "image_data",
  "ocrraw",
  "ocr_raw",
];

export function expectNoForbiddenLearningContextFields(value: unknown) {
  const json = JSON.stringify(value).toLowerCase();
  for (const forbidden of FORBIDDEN_SUBSTRINGS) {
    expect(json).not.toContain(forbidden);
  }
}

export function expectLearningContextWithinLimits(
  snapshot: LearningContextSnapshot,
) {
  expect(snapshot.recentEvents.length).toBeLessThanOrEqual(30);

  for (const surface of snapshot.surfaces) {
    if (surface.kind === "reading") {
      const focus = surface.focus as ReadingLearningContextFocus | undefined;
      expect(focus?.sentences?.length ?? 0).toBeLessThanOrEqual(10);
    }

    if (surface.kind === "media") {
      const focus = surface.focus as MediaLearningContextFocus | undefined;
      expect(focus?.surroundingSegments?.length ?? 0).toBeLessThanOrEqual(7);
    }

    if (surface.kind === "nav") {
      const focus = surface.focus as NavLearningContextFocus | undefined;
      expect(focus?.continueItems?.length ?? 0).toBeLessThanOrEqual(5);
      expect(focus?.sourcePreviews?.length ?? 0).toBeLessThanOrEqual(8);
    }
  }
}

export function expectSerializableForAI(payload: unknown) {
  expect(() => JSON.stringify(payload)).not.toThrow();
  expectNoForbiddenLearningContextFields(payload);
  expect(JSON.stringify(payload).length).toBeLessThanOrEqual(6000);
}
