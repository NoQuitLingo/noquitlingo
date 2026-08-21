import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const patchPath = resolve(
  process.cwd(),
  "../../patches/expo-audio@56.0.13.patch",
);

describe("expo-audio realtime voice patch", () => {
  it("keeps duplex routing and platform echo cancellation enabled", () => {
    const patch = readFileSync(patchPath, "utf8");

    expect(patch).toContain(".playAndRecord");
    expect(patch).toContain(".voiceChat");
    expect(patch).toContain("MediaRecorder.AudioSource.VOICE_COMMUNICATION");
    expect(patch).toContain("MediaRecorder.AudioSource.MIC");
  });
});
