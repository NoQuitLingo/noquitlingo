// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePodcastClipPractice } from "./usePodcastClipPractice";

const { save, session } = vi.hoisted(() => ({
  save: vi.fn(async () => undefined),
  session: { generation: 0 },
}));
vi.mock("../localData/features/podcastClips", () => ({
  savePodcastClipPractice: save,
}));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    getSessionScope: () => "test-account",
    captureLocalAdmissionGuard: () => {
      const generation = session.generation;
      return () => session.generation === generation;
    },
  },
}));

afterEach(() => {
  vi.useRealTimers();
  save.mockClear();
});

it("records one reveal, one effective loop per target and one short burst of returns", () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const { result } = renderHook(() => usePodcastClipPractice(7, "rev-a", "en"));
  const first = { sentenceIndex: 1, startTime: 4, endTime: 8 };
  const second = { sentenceIndex: 2, startTime: 8, endTime: 12 };
  const practice = result.current;
  practice.reveal(first);
  practice.reveal(first);
  practice.loop(second);
  practice.loop(second);
  practice.loop({ startTime: 20, endTime: 30 });
  practice.loop({ startTime: 20, endTime: 30 });

  practice.returnTo(first);
  vi.setSystemTime(1_041_000);
  practice.returnTo(first);
  practice.returnTo(second);
  practice.returnTo(first);
  expect(practice.getObservations().map((item) => item.kind)).toEqual([
    "subtitle_reveal",
    "practice_loop",
    "practice_loop",
  ]);

  vi.setSystemTime(1_045_000);
  practice.returnTo(first);
  practice.returnTo(first);
  expect(practice.getObservations().at(-1)).toMatchObject({
    kind: "repeated_replay",
    sentence_index: 1,
    occurrence_count: 3,
    session_key: "podcast-episode:7",
    learning_language: "en",
    transcript_revision: "rev-a",
    metadata: { transcript_revision: "rev-a" },
  });
  expect(practice.getObservations()[2]).toMatchObject({
    start_seconds: 20,
    end_seconds: 30,
    position_seconds: 25,
  });
  expect(save).toHaveBeenCalledTimes(4);
});

it("drops inline evidence and short-window returns after the account changes", () => {
  const { result } = renderHook(() => usePodcastClipPractice(7, "rev-a", "en"));
  const sentence = { sentenceIndex: 1, startTime: 4, endTime: 8 };
  const practice = result.current;
  practice.reveal(sentence);
  practice.returnTo(sentence);
  practice.returnTo(sentence);
  session.generation += 1;
  expect(practice.getObservations()).toEqual([]);
  practice.returnTo(sentence);
  expect(practice.getObservations()).toEqual([]);
  practice.reveal(sentence);
  expect(save).toHaveBeenCalledTimes(2);
});
