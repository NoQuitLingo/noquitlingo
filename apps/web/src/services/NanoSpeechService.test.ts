import { afterEach, expect, it, vi } from "vitest";
import type {
  NanoSpeechRequest,
  NanoSpeechResponse,
} from "./nanoSpeechProtocol";

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])(
  "recovers from silent startup failure without re-downloading (persistent files: %s)",
  async (persistent) => {
    vi.resetModules();
    const requests: NanoSpeechRequest[] = [];
    const workers: EventTarget[] = [];
    vi.stubGlobal("document", { hidden: false });
    const resume = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", {
      AudioContext: class {
        resume = resume;
      },
    });
    vi.stubGlobal(
      "Worker",
      class extends EventTarget {
        constructor() {
          super();
          workers.push(this);
        }
        postMessage(request: NanoSpeechRequest) {
          requests.push(request);
          if (request.type === "prepare") {
            this.dispatchEvent(
              new MessageEvent("message", {
                data: {
                  type: "prepared",
                  id: request.id,
                  persistent,
                } satisfies NanoSpeechResponse,
              }),
            );
          }
        }
        terminate() {}
      },
    );
    const { warmWebNanoSpeech, webNanoPreparation, NanoPlaybackSession } =
      await import("./NanoSpeechService");

    warmWebNanoSpeech();
    expect(requests).toEqual([]);
    await webNanoPreparation.ensure(); // the separate asset-preparation owner
    warmWebNanoSpeech();
    warmWebNanoSpeech();
    expect(requests.map((r) => r.type)).toEqual(["prepare", "warmup"]);

    workers[0].dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "warmup-error",
          assetUnavailable: false,
        } satisfies NanoSpeechResponse,
      }),
    );
    warmWebNanoSpeech(); // another chapter must not keep retrying
    expect(resume).not.toHaveBeenCalled();
    const session = new NanoPlaybackSession();
    const playback = session.play("water", "danny", () => {});
    expect(workers).toHaveLength(persistent ? 2 : 1);
    expect(requests.map((r) => r.type)).toEqual([
      "prepare",
      "warmup",
      "synthesize",
    ]);
    session.stop();
    await expect(playback).rejects.toMatchObject({ name: "AbortError" });
  },
);
