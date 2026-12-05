import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { transformSync } from "esbuild";
import { expect, it, vi } from "vitest";
import { NanoEnglishFrontend } from "../../../packages/shared/src/speech/nano/english";
import buildWorklet from "./build-nano-english-worklet.cjs";

it("runs without RN/DOM globals and asks the owning runtime for unseen words only", async () => {
  const bytes = readFileSync(
    new URL(
      "../../../packages/shared/src/speech/nano/assets/english-frontend.json.gz",
      import.meta.url,
    ),
  );
  const { code } = transformSync(readFileSync(buildWorklet(), "utf8"), {
    format: "cjs",
  });
  const worker = createContext({ module: { exports: {} }, bytes });
  runInContext(code + "\nmodule.exports.open(new Uint8Array(bytes));", worker);
  const passes = worker.module.exports;

  // A cancelled first inference must not leave a bogus pronunciation in the worker's memo.
  const pending = Promise.withResolvers();
  const encoded = { last_hidden_state: { data: Float32Array.of(1) } };
  const encoder = {
    run: vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(encoded),
  };
  const decoder = {
    run: async ({ input_ids }) => {
      const length = input_ids.data.length;
      const scores = new Float32Array(length * 63);
      scores[(length - 1) * 63 + (length === 1 ? 4 : 2)] = 1; // /A/, then EOS
      return { logits: { data: scores, dims: [1, length, 63] } };
    },
  };
  const loadSession = vi.fn(async (id) =>
    id === "g2pEncoder" ? encoder : decoder,
  );
  const frontend = new NanoEnglishFrontend(passes, { loadSession });
  expect(await frontend.phonemize("wrong")).toEqual(["ɹˈɔŋ"]);
  expect(loadSession).not.toHaveBeenCalled();

  const controller = new AbortController();
  const cancelled = frontend.phonemize("zorpvexling", controller.signal);
  await vi.waitFor(() => expect(encoder.run).toHaveBeenCalledOnce());
  controller.abort();
  pending.resolve(encoded);
  await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });

  expect(await frontend.phonemize("zorpvexling")).toEqual(["A"]);
  expect(await frontend.phonemize("zorpvexling")).toEqual(["A"]);
  expect(encoder.run).toHaveBeenCalledTimes(2); // cancelled + successful, then a memo hit
  expect(loadSession.mock.calls.flat()).toEqual(["g2pEncoder", "g2pDecoder"]);
});
