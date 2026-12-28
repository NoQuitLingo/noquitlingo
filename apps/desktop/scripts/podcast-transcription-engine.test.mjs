import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";
import {
  decodeAlignment,
  alignmentWords,
} from "../src/main/podcastTranscription/native/alignment.mjs";
import { ctcIntervals } from "../src/main/podcastTranscription/native/funasr.mjs";
import { whisperWords } from "../src/main/podcastTranscription/native/whisper.mjs";
import {
  speechClips,
  recognizePodcast,
} from "../src/main/podcastTranscription/native/inference.mjs";

test("Qwen uses a neighboring prediction for collapsed endpoints and never fills an unsupported interval", () => {
  assert.deepEqual(alignmentWords("It's a café. 雨天"), [
    "It's",
    "a",
    "café",
    "雨",
    "天",
  ]);
  const logits = new Float32Array(20000).fill(-100);
  for (const [i, bin] of [1, 3, 3, 3].entries()) logits[i * 5000 + bin] = 5;
  // Both top classes on the last row are too early, the third is valid.
  logits[15002] = 4.5;
  logits[15004] = 4;
  assert.deepEqual(decodeAlignment(logits, ["go", "to"], 400), [
    { text: "go", t0Ms: 80, t1Ms: 240 },
    { text: "to", t0Ms: 240, t1Ms: 320 },
  ]);
  assert.throws(() => decodeAlignment(logits, ["go", "to"], 300), /Unaligned/);
  assert.throws(
    () => decodeAlignment(new Float32Array(10000), ["ambiguous"], 400),
    /Unaligned/,
  );
  logits[15004] = -100;
  assert.throws(() => decodeAlignment(logits, ["go", "to"], 1000), /Unaligned/);
});

test("Nano CTC separates repeated tokens and leaves intervening blank frames untimed", () => {
  const blank = 60514;
  const logits = new Float32Array(5 * 60515).fill(-10);
  for (const [frame, id] of [10, 10, blank, blank, 10].entries())
    logits[frame * 60515 + id] = 5;
  assert.deepEqual(ctcIntervals(logits, 5, [10, 10]), [
    { t0Ms: 0, t1Ms: 120 },
    { t0Ms: 240, t1Ms: 300 },
  ]);
  assert.throws(
    () => ctcIntervals(logits.subarray(0, 2 * 60515), 2, [10, 10]),
    /No CTC path/,
  );
});

test("Whisper keeps DTW subwords together and projects speech across a removed pause", () => {
  const out = whisperWords(
    ["Ġbe", "eline", ",", "Ġnow"],
    [0, 1, 2, 3],
    [0, 4, 8, 9, 14],
    [
      { start: 0, from: 0, to: 3200 },
      { start: 16000, from: 3200, to: 6400 },
    ],
  );
  assert.deepEqual(out.words, [
    { text: " beeline", t0Ms: 0, t1Ms: 160 },
    { text: " now", t0Ms: 1000, t1Ms: 1080 },
  ]);
  assert.equal(out.text, "beeline,\n now");
});

test("native clips preserve source offsets and mismatched recognizers fail before inference", async () => {
  const audio = new Float32Array(121 * 16000);
  let samples = 0;
  for (const { pcm, offsetMs } of speechClips(audio)) {
    assert.equal(offsetMs, samples / 16);
    assert(pcm.length <= 60 * 16000);
    samples += pcm.length;
  }
  assert.equal(samples, audio.length);
  await assert.rejects(
    recognizePodcast(null, { arch: "qwen3_asr", variant: "wrong" }, audio, {
      id: "qwen3-asr-1.7b",
    }),
    /Unexpected ASR/,
  );
});

test("dev needs a staged Windows x64 engine; the packaged resource path stays supported", () => {
  const resources = path.join("desktop", "resources");
  const runtime = path.join(resources, "podcast-transcriber", "win32-x64");
  const files = new Set([path.join(runtime, "utility.mjs")]);
  const resolveFor = (platform, arch) =>
    loadDesktopTs(
      "main/podcastTranscription/engine.ts",
      {
        electron: {},
        "node:fs": { existsSync: (file) => files.has(file) },
        "node:path": path,
        "./timing": {},
      },
      { process: { platform, arch } },
    ).resolvePodcastTranscriberDirectory;

  const windows = resolveFor("win32", "x64");
  assert.equal(windows(resources, false), undefined);
  assert.equal(
    windows("installed-resources", true),
    path.join("installed-resources", "podcast-transcriber", "win32-x64"),
  );
  files.add(
    path.join(
      runtime,
      "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node",
    ),
  );
  assert.equal(windows(resources, false), runtime);
  assert.equal(resolveFor("win32", "arm64")(resources, false), undefined);
  assert.equal(resolveFor("linux", "x64")(resources, false), undefined);
});

// A fresh process is required after a native crash; a manual GPU selection
// must never be silently replaced by another device.
function exercise(hardware, failure, id = "nano") {
  const directory = path.resolve("staged-transcriber");
  const attempts = [];
  let running = false;
  const utilityProcess = {
    fork(entry, _, options) {
      assert.equal(entry, path.join(directory, "utility.mjs"));
      assert.equal(options.cwd, directory);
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
      "node:fs": {},
      "node:path": path,
      "./timing": { toTimedTranscript: () => ({}) },
    },
    {
      process: { env: {} },
      setTimeout,
      clearTimeout,
    },
  );
  return {
    attempts,
    result: transcribe(
      directory,
      "audio",
      { id, modelPath: "model", dependencies: {} },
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
  const unsupported = exercise("gpu-1", "device", "faster-whisper-large-v3");
  await assert.rejects(unsupported.result);
  assert.deepEqual(unsupported.attempts, []);
  const badAudio = exercise("auto", "decode");
  await assert.rejects(badAudio.result);
  assert.deepEqual(badAudio.attempts, ["auto"]);
});
