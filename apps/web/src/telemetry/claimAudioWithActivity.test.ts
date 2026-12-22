import { afterEach, expect, it, vi } from "vitest";
import { claimAudioWithActivity } from "./claimAudioWithActivity";
import { webUsageActivity } from "./invitationActivity";
import { webAudioOwnership } from "../services/WebAudioOwnership";

const auth = vi.hoisted(() => ({ generation: 0 }));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    captureLocalAdmissionGuard: () => {
      const generation = auth.generation;
      return () => generation === auth.generation;
    },
  },
}));
class AudioElement extends EventTarget {
  paused = false;
  ended = false;
  seeking = false;
  readyState = 4;
}
afterEach(() => {
  webAudioOwnership.retireActive();
  auth.generation = 0;
});

it("moves observation with the physical lease and never admits the replacement account", () => {
  const oldAudio = new AudioElement();
  const audio = new AudioElement();
  const stop = vi.fn();
  const old = claimAudioWithActivity({
    audio: oldAudio,
    kind: "podcast-normal",
    ownerId: "old",
    stop,
  });
  const current = claimAudioWithActivity({
    audio,
    kind: "audiobook-normal",
    ownerId: "current",
    stop: vi.fn(),
  });
  oldAudio.dispatchEvent(new Event("playing"));
  old.release();
  expect(stop).toHaveBeenCalledOnce();
  expect(current.isCurrent()).toBe(true);
  expect(webUsageActivity.stoppingPoint()).toMatchObject({
    audioRegistered: true,
    playing: false,
    audioBusy: true,
  });
  audio.dispatchEvent(new Event("playing"));
  expect(webUsageActivity.stoppingPoint().playing).toBe(true);
  auth.generation++;
  expect(webUsageActivity.stoppingPoint().audioRegistered).toBe(false);
  current.release();
  expect(webUsageActivity.stoppingPoint().audioBusy).toBe(false);
});
