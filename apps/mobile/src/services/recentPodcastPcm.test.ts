import { Buffer } from "buffer";
import { expect, it } from "vitest";
import { RecentPodcastPcm } from "./recentPodcastPcm";

function chunk(second: number, sourceGeneration = 1) {
  const pcm = Buffer.alloc(32000);
  for (let sample = 0; sample < 16000; sample++)
    pcm.writeInt16LE(second, sample * 2);
  return {
    byteLength: pcm.length,
    frameCount: 16000,
    channelCount: 1 as const,
    mediaStartTime: second,
    mediaEndTime: second + 1,
    sampleRate: 16000 as const,
    pcm16Base64: pcm.toString("base64"),
    sequence: second,
    sourceGeneration,
    tapGeneration: 1,
    droppedPacketCount: 0,
  };
}

it("crops recent PCM at the actual playhead and excludes decoded future speech", () => {
  const history = new RecentPodcastPcm();
  for (let second = 0; second < 40; second++) history.push(chunk(second));
  const window = history.snapshot(15, 30.5)!;
  expect(window.mediaStartSeconds).toBe(15.5);
  expect(window.mediaEndSeconds).toBe(30.5);
  const pcm = Buffer.from(window.pcmBase64, "base64");
  expect(pcm.length).toBe(480000);
  expect(pcm.readInt16LE(0)).toBe(15);
  expect(pcm.readInt16LE(pcm.length - 2)).toBe(30);
  history.reset();
  expect(window.isCurrent()).toBe(false);
  expect(history.snapshot(15, 30.5)).toBeNull();
});

it("maps independently rounded native PCM frames onto their media intervals", () => {
  const history = new RecentPodcastPcm();
  // Observed Media3 packets retain source timing while each resampled packet
  // rounds its frame count down: 640 samples cover slightly over 40 ms.
  for (let index = 0; index < 400; index++) {
    const pcm = Buffer.alloc(1280);
    for (let sample = 0; sample < 640; sample++)
      pcm.writeInt16LE(index, sample * 2);
    history.push({
      ...chunk(index),
      byteLength: pcm.length,
      frameCount: 640,
      mediaStartTime: index * 0.0401,
      mediaEndTime: (index + 1) * 0.0401,
      pcm16Base64: pcm.toString("base64"),
    });
  }
  const window = history.snapshot(15, 15)!;
  expect(window).not.toBeNull();
  expect(window.mediaStartSeconds).toBe(0);
  expect(window.mediaEndSeconds).toBe(15);
  const pcm = Buffer.from(window.pcmBase64, "base64");
  expect(pcm.length).toBe(480000);
  expect(pcm.readInt16LE(0)).toBe(0);
  expect(pcm.readInt16LE(pcm.length - 2)).toBe(374);
});

it("retains frozen audio across tap resets but retires it on source transitions", () => {
  const history = new RecentPodcastPcm();
  for (let second = 0; second < 20; second++) history.push(chunk(second));
  const frozen = history.snapshot(15, 19)!;
  const bytes = frozen.pcmBase64;

  // Media3 bumps tapGeneration when pausing after the click-time capture.
  history.push({ ...chunk(20), tapGeneration: 2 });
  expect(frozen.isCurrent()).toBe(false);
  expect(frozen.isSameSource?.()).toBe(true);
  expect(frozen.pcmBase64).toBe(bytes);
  expect(history.snapshot(15, 21)).toBeNull();

  history.invalidateSource();
  expect(frozen.isSameSource?.()).toBe(false);
  for (let second = 0; second < 20; second++) history.push(chunk(second));
  const next = history.snapshot(15, 19)!;
  history.push(chunk(20, 2));
  expect(next.isSameSource?.()).toBe(false);
  history.push(chunk(21, 1));
  expect(next.isSameSource?.()).toBe(false);
});

it("bounds history and refuses to join different episodes or missing packets", () => {
  const history = new RecentPodcastPcm();
  for (let second = 0; second < 100; second++) history.push(chunk(second));
  expect(history.snapshot(15, 30)).toBeNull();
  expect(history.snapshot(15, 99)).not.toBeNull();
  history.push(chunk(100, 2));
  expect(history.snapshot(15, 101)).toBeNull();
  for (let second = 101; second < 120; second++) history.push(chunk(second, 2));
  const window = history.snapshot(15, 119)!;
  history.push(chunk(121, 2));
  expect(window.isCurrent()).toBe(false);
  expect(history.snapshot(15, 122)).toBeNull();

  history.reset();
  for (let second = 0; second < 20; second++) {
    const packet = chunk(second);
    const gap = second >= 8 ? 0.005 : 0;
    history.push({
      ...packet,
      mediaStartTime: packet.mediaStartTime + gap,
      mediaEndTime: packet.mediaEndTime + gap,
    });
  }
  // A real 5 ms gap cannot be repaired as fractional-frame rounding.
  expect(history.snapshot(15, 20)).toBeNull();
});
