import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

// A fresh process is required after a native crash; a manual GPU selection
// must never be silently replaced by another device.
function exercise(hardware, failure) {
  const attempts = [];
  let running = false;
  const utilityProcess = {
    fork() {
      assert.equal(running, false);
      running = true;
      const child = new EventEmitter();
      child.kill = () => {
        running = false;
        child.emit("exit");
      };
      child.postMessage = (request) => {
        attempts.push(request.hardware);
        if (request.hardware === "cpu") {
          child.emit("message", {
            type: "result",
            result: {},
            durationMs: 1000,
          });
        } else if (failure === "crash") child.kill();
        else child.emit("message", { type: "error", code: failure });
      };
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  };
  const { transcribe } = loadDesktopTs(
    "main/podcastTranscription/engine.ts",
    {
      electron: { utilityProcess },
      "node:path": path,
      "./timing": { toTimedTranscript: () => ({}) },
    },
    {
      process: { env: {}, resourcesPath: "resources" },
      setTimeout,
      clearTimeout,
    },
  );
  return {
    attempts,
    result: transcribe(
      "audio",
      "model",
      hardware,
      new AbortController().signal,
      () => {},
    ),
  };
}

test("only Auto can retry a failed accelerator in a fresh CPU process", async () => {
  for (const failure of ["device", "inference", "crash"]) {
    const automatic = exercise("auto", failure);
    await automatic.result;
    assert.deepEqual(automatic.attempts, ["auto", "cpu"]);
    const manual = exercise("gpu-1", failure);
    await assert.rejects(manual.result);
    assert.deepEqual(manual.attempts, ["gpu-1"]);
  }
  const badAudio = exercise("auto", "decode");
  await assert.rejects(badAudio.result);
  assert.deepEqual(badAudio.attempts, ["auto"]);
});
