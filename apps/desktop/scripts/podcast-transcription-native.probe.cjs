// Run with an Electron runtime containing the staged
// resources/podcast-transcriber tree, a disposable --user-data-dir, and
// NOQUITLINGO_PODCAST_PROBE_MODEL pointing at an already verified Nano GGUF.
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { app, utilityProcess } = require("electron");

app.enableSandbox();
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND");
const root = join(
  process.resourcesPath,
  "podcast-transcriber",
  `${process.platform}-${process.arch}`,
);
const audioPath = join(
  __dirname,
  "../../web/src/features/desktop-onboarding/artwork/rainy-morning.mp3",
);
const modelPath = process.env.NOQUITLINGO_PODCAST_PROBE_MODEL;

function request(message) {
  return new Promise((resolve) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) =>
        /^(SystemRoot|WINDIR|SystemDrive|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|NUMBER_OF_PROCESSORS)$/i.test(
          name,
        ),
      ),
    );
    const child = utilityProcess.fork(join(root, "utility.mjs"), [], {
      cwd: root,
      stdio: "ignore",
      env,
    });
    const messages = [];
    const timer = setTimeout(() => child.kill(), 120_000);
    child.once("spawn", () => child.postMessage(message));
    child.once("error", () => child.kill());
    child.on("message", (reply) => {
      messages.push(reply);
      if (reply.type !== "running") child.kill();
    });
    child.once("exit", () => {
      clearTimeout(timer);
      resolve(messages);
    });
  });
}

let phase = "startup";
app
  .whenReady()
  .then(async () => {
    assert(modelPath);
    const { toTimedTranscript } =
      await import("../src/main/podcastTranscription/timing.ts");
    phase = "devices";
    const [list] = await request({ type: "devices" });
    assert.equal(list?.type, "devices");
    const gpu = list.devices[0];
    if (process.argv.includes("--require-gpu")) assert(gpu);
    phase = "rejection checks";
    const job = {
      type: "transcribe",
      id: "nano",
      dependencies: {},
      modelPath,
      audioPath,
    };
    assert.deepEqual(await request({ ...job, hardware: "unavailable" }), [
      { type: "error", code: "device" },
    ]);
    assert.deepEqual(
      await request({
        ...job,
        hardware: "cpu",
        audioPath: "https://example.invalid/podcast.mp3",
      }),
      [{ type: "error", code: "decode" }],
    );
    for (const target of [{ id: "cpu", name: "CPU" }, ...(gpu ? [gpu] : [])]) {
      phase = target.id === "cpu" ? "cpu" : "gpu";
      const start = performance.now();
      const [running, reply] = await request({ ...job, hardware: target.id });
      assert.equal(running?.type, "running");
      assert.equal(running.device, target.name);
      assert.equal(reply?.type, "result");
      assert(Math.abs(reply.durationMs - 33000) < 150);
      const { segments } = toTimedTranscript(reply.result, reply.durationMs);
      assert(segments.length > 1);
      console.log(
        JSON.stringify({
          hardware: phase,
          durationMs: reply.durationMs,
          elapsedMs: Math.round(performance.now() - start),
          words: reply.result.words.length,
          sentences: segments.length,
        }),
      );
    }
    app.exit(0);
  })
  .catch(() => {
    console.error(`Native podcast probe failed: ${phase}`);
    app.exit(1);
  });
