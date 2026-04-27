import { describe, expect, it } from "vitest";

import { resolveLatestPositionFromSources } from "./localProgress";

describe("localProgress", () => {
  it("uses server current position over a newer local timestamp when online", () => {
    const latest = resolveLatestPositionFromSources({
      local: {
        episodeId: 1,
        position: 6178,
        isFinished: false,
        timestamp: Date.now() + 10_000,
        deviceId: "mobile-device",
        deviceType: "mobile",
        playbackRate: 1,
      },
      server: {
        position_seconds: 871,
        progress_percent: 11.9,
        is_finished: false,
      },
    });

    expect(latest.position).toBe(871);
    expect(latest.isFinished).toBe(false);
  });

  it("normalizes legacy local current_position when server progress is unavailable", () => {
    const latest = resolveLatestPositionFromSources({
      local: {
        episodeId: 1,
        current_position: 98,
        position: undefined,
        isFinished: false,
        timestamp: Date.now(),
        deviceId: "desktop-device",
        deviceType: "desktop",
        playbackRate: 1,
      } as any,
      server: null,
    });

    expect(latest.position).toBe(98);
    expect(latest.isFinished).toBe(false);
  });

  it("falls back to local progress when server progress is unavailable", () => {
    const latest = resolveLatestPositionFromSources({
      local: {
        episodeId: 1,
        position: 125,
        isFinished: true,
        timestamp: Date.now(),
        deviceId: "desktop-device",
        deviceType: "desktop",
        playbackRate: 1,
      },
      server: null,
    });

    expect(latest.position).toBe(125);
    expect(latest.isFinished).toBe(true);
  });
});
