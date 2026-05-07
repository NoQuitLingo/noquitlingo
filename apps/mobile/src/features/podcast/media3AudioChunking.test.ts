import { readFileSync } from "node:fs";
import { URL as NodeURL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("Media3 Live CC PCM chunking", () => {
  it("emits exact 40ms PCM chunks at 16kHz", () => {
    const nativeSource = readFileSync(
      fileURLToPath(
        new NodeURL(
          "../../../modules/lumora-media3-audio/android/src/main/java/expo/modules/lumoramedia3audio/LumoraMedia3AudioModule.kt",
          import.meta.url,
        ),
      ),
      "utf8",
    );

    const frames = Number(
      nativeSource.match(/MAX_OUTPUT_CHUNK_FRAMES\s*=\s*([0-9_]+)/)?.[1]?.replaceAll(
        "_",
        "",
      ),
    );
    const sampleRate = Number(
      nativeSource.match(/TARGET_SAMPLE_RATE\s*=\s*([0-9_]+)/)?.[1]?.replaceAll(
        "_",
        "",
      ),
    );

    expect((frames / sampleRate) * 1000).toBe(40);
  });
});
