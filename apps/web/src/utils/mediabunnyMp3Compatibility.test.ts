import { BufferSource, Input, MP3 } from "mediabunny";
import { describe, expect, it } from "vitest";

const MPEG1_LAYER3_320_KBPS_FRAME_SIZE = 1_044;

function mp3WithChangingStereoMode(): Uint8Array {
  const bytes = new Uint8Array(MPEG1_LAYER3_320_KBPS_FRAME_SIZE * 2);
  // Some real Podcast MP3s use stereo for their first informational frame and
  // joint stereo for the following audio frame. Both modes still have two
  // channels and are valid members of one stream.
  bytes.set([0xff, 0xfb, 0xe0, 0x00], 0);
  bytes.set([0xff, 0xfb, 0xe0, 0x40], MPEG1_LAYER3_320_KBPS_FRAME_SIZE);
  return bytes;
}

describe("Mediabunny MP3 compatibility patch", () => {
  it("accepts a two-channel stream whose stereo mode changes after frame one", async () => {
    const input = new Input({
      formats: [MP3],
      source: new BufferSource(mp3WithChangingStereoMode()),
    });

    try {
      await expect(input.canRead()).resolves.toBe(true);
    } finally {
      input.dispose();
    }
  });
});
