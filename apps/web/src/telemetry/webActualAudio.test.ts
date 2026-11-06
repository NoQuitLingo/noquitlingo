import { afterEach, expect, it, vi } from "vitest";
import { ActiveUseClock } from "@lumoralingo/shared/telemetry";
import { webUsageActivity } from "./invitationActivity";
import { observeWebActualAudio } from "./webActualAudio";

class AudioElement extends EventTarget {
  paused = true;
  ended = false;
  seeking = false;
  readyState = 0;
  get currentTime(): never {
    throw new Error("Position must not measure active time");
  }
  get playbackRate(): never {
    throw new Error("Rate must not scale real elapsed time");
  }
}
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
  vi.restoreAllMocks();
});
function setup(startAt = 0) {
  let now = startAt;
  let current = true;
  let active = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  cleanup.push(
    webUsageActivity.bind(
      new ActiveUseClock(
        {
          counting: true,
          checkpoint() {},
          observeInterval: (window) => {
            active += window.audioPlayingMs;
          },
        },
        () => current,
      ),
    ),
  );
  const audio = new AudioElement();
  const observer = observeWebActualAudio(audio, () => current);
  cleanup.push(observer.dispose);
  const event = (name: string, at = now) => {
    const event = new Event(name);
    Object.defineProperty(event, "timeStamp", { value: at });
    audio.dispatchEvent(event);
  };
  const progress = (at: number, eventAt = at) => {
    now = at;
    event("timeupdate", eventAt);
    observer.checkpoint();
  };
  const play = () => {
    audio.paused = false;
    audio.readyState = 4;
    event("playing");
  };
  return {
    audio,
    observer,
    event,
    progress,
    play,
    active: () => active,
    retire: () => {
      current = false;
    },
  };
}

it("rejects queued playing events for a paused/loading or replaced source", () => {
  const h = setup(10_000);
  h.audio.readyState = 4;
  h.event("playing"); // Old source event delivered after its successor paused it.
  expect(webUsageActivity.stoppingPoint().playing).toBe(false);
  h.audio.paused = false;
  h.audio.readyState = 0;
  h.event("playing");
  expect(webUsageActivity.stoppingPoint().playing).toBe(false);
  h.audio.readyState = 4;
  h.event("playing", 9_999); // The event predates this observer's ownership.
  expect(webUsageActivity.stoppingPoint().playing).toBe(false);
  h.event("playing");
  expect(webUsageActivity.stoppingPoint().playing).toBe(true);
  h.progress(20_000);
  expect(h.active()).toBe(10_000);
});

it("counts only confirmed elapsed playback, excluding preload, pause, seek and buffering", () => {
  const h = setup();
  h.progress(10_000);
  expect(h.active()).toBe(0);
  h.play();
  h.progress(20_000);
  expect(h.active()).toBe(10_000);
  h.audio.seeking = true;
  h.event("seeking");
  h.progress(30_000);
  h.audio.seeking = false;
  h.play();
  h.progress(40_000);
  h.audio.readyState = 2;
  h.event("waiting");
  h.progress(50_000);
  h.play();
  h.progress(60_000);
  h.audio.paused = true;
  h.event("pause");
  h.progress(70_000);
  expect(h.active()).toBe(30_000);
  expect(webUsageActivity.stoppingPoint().playing).toBe(false);
});

it("does not invent playback during a suspended JS gap or backfill a delayed event", () => {
  const h = setup();
  h.play();
  h.progress(90_000); // No trustworthy native counter exists for this gap.
  expect(h.active()).toBe(0);
  h.progress(100_000, 90_000); // Event predates this measurement window.
  expect(h.active()).toBe(0);
  h.progress(110_000);
  expect(h.active()).toBe(10_000);
});

it("keeps background media eligible but rejects retired context and disposed callbacks", () => {
  const h = setup();
  h.play();
  webUsageActivity.setVisible(false);
  h.progress(10_000);
  expect(h.active()).toBe(10_000);
  h.retire();
  h.progress(20_000);
  expect(h.active()).toBe(10_000);
  h.observer.dispose();
  h.progress(30_000);
  expect(h.active()).toBe(10_000);
});
