import { readFileSync } from "node:fs";
import type { NanoRuntime } from "@noquitlingo/shared/speech/nano";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NanoSpeechRequest } from "./nanoSpeechProtocol";

const engine = vi.hoisted(() => ({ prepare: vi.fn(), synthesize: vi.fn() }));
vi.mock("@noquitlingo/shared/speech/nano", () => ({
  NanoSpeechEngine: class {
    constructor(private readonly runtime: NanoRuntime) {}
    prepare = () => engine.prepare(this.runtime);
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

it("rejects a language mismatch before loading the English lexicon", async () => {
  dispatch({
    type: "synthesize",
    learningLanguage: "es",
    id: 1,
    text: "agua",
    voice: "danny",
  });
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", id: 1 }),
    ),
  );
  expect(engine.prepare).not.toHaveBeenCalled();
  expect(engine.synthesize).not.toHaveBeenCalled();
});

it("shares one silent warm-up with an early tap and a later chapter", async () => {
  const startup = Promise.withResolvers<void>();
  engine.prepare.mockReturnValue(startup.promise);
  dispatch({ type: "warmup" });
  await vi.waitFor(() => expect(engine.prepare).toHaveBeenCalledOnce());
  expect(engine.synthesize).not.toHaveBeenCalled();
  dispatch({
    type: "synthesize",
    learningLanguage: "en",
    id: 2,
    text: "water",
    voice: "danny",
  });
  startup.resolve();
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "result", id: 2 }),
      expect.any(Array),
    ),
  );

  dispatch({ type: "warmup" });
  dispatch({
    type: "synthesize",
    learningLanguage: "en",
    id: 4,
    text: "take care",
    voice: "danny",
  });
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
  dispatch({
    type: "synthesize",
    learningLanguage: "en",
    id: 2,
    text: "water",
    voice: "danny",
  });
  await vi.waitFor(() =>
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ type: "result", id: 2 }),
      expect.any(Array),
    ),
  );
  expect(engine.prepare).toHaveBeenCalledTimes(2);
  expect(engine.synthesize).toHaveBeenCalledOnce();
});

it("builds the contextual English lexicon in the browser worker from verified cached data", async () => {
  const bytes = readFileSync(
    new URL(
      "../../../../packages/shared/src/speech/nano/assets/english-frontend.bin",
      import.meta.url,
    ),
  );
  const match = vi
    .fn()
    .mockResolvedValueOnce(new Response(new Uint8Array(bytes.length)))
    .mockResolvedValueOnce(new Response(bytes));
  const evict = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("caches", { open: async () => ({ match, delete: evict }) });
  dispatch({ type: "warmup" });
  await vi.waitFor(() => expect(engine.prepare).toHaveBeenCalledOnce());
  const [runtime] = engine.prepare.mock.calls[0] as [NanoRuntime];
  await expect(runtime.loadEnglish()).rejects.toThrow(
    "Local speech asset is not prepared",
  );
  expect(evict).toHaveBeenCalledOnce();

  const lexicon = await runtime.loadEnglish();
  expect(await lexicon.finish("I read it yesterday.", [])).toEqual([
    "ˌI ɹˈɛd ɪt jˈɛstəɹdˌA.",
  ]);
  expect(await lexicon.finish("I will read it tomorrow.", [])).toEqual([
    "ˌI wɪl ɹˈid ɪt təmˈɑɹO.",
  ]);
});
