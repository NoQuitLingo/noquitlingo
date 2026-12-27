import { describe, expect, it, vi } from "vitest";
import {
  observeNativeUi,
  parseLaunchTiming,
  parseStartupLog,
  summarizeNativeUi,
} from "./cache-journey-observation.mjs";

describe("bounded native journey observations", () => {
  it("allows early-exit misses without swallowing actual app or transport failures", async () => {
    const sleep = vi.fn(async () => {});
    const pending = vi.fn(async () => "Loading");
    expect(await observeNativeUi(/metadata/, pending, sleep, false)).toBeNull();
    expect(pending).toHaveBeenCalledTimes(15);
    await expect(observeNativeUi(/metadata/, pending, sleep)).rejects.toThrow(
      "Native UI did not reach",
    );
    await expect(
      observeNativeUi(
        /metadata/,
        async () => "metadata keeps stopping",
        sleep,
        false,
      ),
    ).rejects.toThrow("Native app blocker");
    await expect(
      observeNativeUi(
        /metadata/,
        async () => {
          throw new Error("adb unavailable");
        },
        sleep,
        false,
      ),
    ).rejects.toThrow("adb unavailable");
  });
  it("strips unknown phases and fields from process-scoped logs and bounds output", () => {
    const row = {
      phase: "js-entry",
      sequence: 1,
      wallMs: 1790100000000,
      elapsedMs: 2,
    };
    const line = `[NoQuitLingoStartup] ${JSON.stringify({ ...row, secret: "never retain" })}`;
    expect(
      parseStartupLog(
        `${line}\n[NoQuitLingoStartup] {"phase":"private"}\nordinary private log`,
      ),
    ).toEqual([row]);
    expect(parseStartupLog(Array(100).fill(line).join("\n"))).toHaveLength(64);
  });
  it("retains only fixed screen-state flags, never native text or titles", () => {
    const result = summarizeNativeUi(
      'Button "Home" id="mobile-tab-home" [clickable,selected]\nButton "Open private learning title details"\nhttps://private.example/?token=secret',
    );
    expect(result.homeTabSelected).toBe(true);
    expect(result.shelfActionPresent).toBe(true);
    expect(
      Object.values(result).every((value) => typeof value === "boolean"),
    ).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private");
  });
  it("distinguishes admission and development entry screens without retaining text", () => {
    expect(summarizeNativeUi('id="login-submit-button"').signInPresent).toBe(
      true,
    );
    expect(summarizeNativeUi("Development Build").devLauncherPresent).toBe(
      true,
    );
    expect(summarizeNativeUi("Reload").devMenuPresent).toBe(true);
    expect(summarizeNativeUi("Loading").signInPresent).toBe(false);
  });
  it("does not invent Android TTID when the system did not report it", () => {
    expect(
      parseLaunchTiming("1790100000000\nTotalTime: 1250\nWaitTime: 1270"),
    ).toEqual({ deviceLaunchMs: 1790100000000, androidInitialDisplayMs: 1250 });
    expect(
      parseLaunchTiming("Warning: existing activity\nTotalTime: -1"),
    ).toEqual({ deviceLaunchMs: null, androidInitialDisplayMs: null });
  });
});
