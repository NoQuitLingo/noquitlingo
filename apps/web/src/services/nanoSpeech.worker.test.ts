import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NanoSpeechRequest } from "./nanoSpeechProtocol";

const engine = vi.hoisted(() => ({ prepare: vi.fn(), synthesize: vi.fn() }));
vi.mock("@lumoralingo/shared/speech/nano", () => ({
  NanoSpeechEngine: class {
    prepare = engine.prepare;
    synthesize = engine.synthesize;
  },
}));

let dispatch: (request: NanoSpeechRequest) => void;
const reply = vi.fn();
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  engine.synthesize.mockResolvedValue({ wav: Uint8Array.of(1, 2) });
  vi.stubGlobal("self", {
    addEventListener(
      _: string,
      handler: (event: { data: NanoSpeechRequest }) => void,
    ) {
      dispatch = (data) => handler({ data });
    },
    postMessage: reply,
  });
  await import("./nanoSpeech.worker");
});
afterEach(() => vi.unstubAllGlobals());

it("shares one silent warm-up with an early tap and a later chapter", async () => {
  const startup = Promise.withResolvers<void>();
  engine.prepare.mockReturnValue(startup.promise);
  dispatch({ type: "warmup" });
  await vi.waitFor(() => expect(engine.prepare).toHaveBeenCalledOnce());
  expect(engine.synthesize).not.toHaveBeenCalled();
  dispatch({ type: "synthesize", id: 2, text: "water", voice: "danny" });
  startup.resolve();
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "result", id: 2 }),
      expect.any(Array),
    ),
  );

  dispatch({ type: "warmup" });
  dispatch({ type: "synthesize", id: 4, text: "take care", voice: "danny" });
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "result", id: 4 }),
      expect.any(Array),
    ),
  );
  expect(engine.prepare).toHaveBeenCalledOnce();
  expect(engine.synthesize.mock.calls.map(([text]) => text)).toEqual([
    "water",
    "take care",
  ]);
});

it("retries a failed warm-up on the first actual pronunciation", async () => {
  engine.prepare.mockRejectedValueOnce(new Error("temporarily unavailable"));
  dispatch({ type: "warmup" });
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith({
      type: "warmup-error",
      assetUnavailable: false,
    }),
  );
  dispatch({ type: "synthesize", id: 2, text: "water", voice: "danny" });
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "result", id: 2 }),
      expect.any(Array),
    ),
  );
  expect(engine.prepare).toHaveBeenCalledTimes(2);
  expect(engine.synthesize).toHaveBeenCalledOnce();
});
