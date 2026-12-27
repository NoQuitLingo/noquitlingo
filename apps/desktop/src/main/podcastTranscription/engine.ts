import { utilityProcess } from "electron";
import { join } from "node:path";
import { toTimedTranscript } from "./timing";
import type { PodcastModels } from "./models";
import type { PodcastDevice } from "../../shared/podcastTranscription";

type Run = Awaited<ReturnType<PodcastModels["verifiedModel"]>> & {
  type: "transcribe";
  hardware: string;
  audioPath: string;
};
type Reply =
  | { type: "devices"; devices: PodcastDevice[] }
  | {
      type: "result";
      result: Parameters<typeof toTimedTranscript>[0];
      durationMs: number;
    }
  | {
      type: "error";
      code: "device" | "decode" | "runtime" | "inference" | "crash";
    }
  | { type: "running"; device: string };

// A disposable, non-networked worker: no renderer credentials, inherited Node
// options, provider overrides, or native stderr in the app logs. Wait for exit
// before unlocking a memory-mapped model or starting a CPU retry.
function invoke(
  request: Run | { type: "devices" },
  signal: AbortSignal,
  onRunning?: (device: string) => void,
) {
  signal.throwIfAborted();
  const directory = join(
    process.resourcesPath,
    "podcast-transcriber",
    "win32-x64",
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(SystemRoot|WINDIR|SystemDrive|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramData|NUMBER_OF_PROCESSORS)$/i.test(
        name,
      ),
    ),
  );
  const child = utilityProcess.fork(join(directory, "utility.mjs"), [], {
    env: { ...env, ORT_DISABLE_TELEMETRY: "1" },
    cwd: directory,
    stdio: "ignore",
    serviceName: "Podcast transcription",
  });
  return new Promise<Reply>((resolve, reject) => {
    let reply: Reply | undefined;
    const stop = () => {
      child.kill();
    };
    const timer = setTimeout(
      stop,
      request.type === "devices" ? 30_000 : 4 * 60 * 60 * 1000,
    );
    signal.addEventListener("abort", stop, { once: true });
    child.once("exit", () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else resolve(reply ?? { type: "error", code: "crash" });
    });
    child.once("error", stop);
    child.on("message", (message: Reply) => {
      if (reply || signal.aborted) return;
      if (message?.type === "running") {
        onRunning?.(message.device);
        return;
      }
      reply = message;
      stop();
    });
    child.once("spawn", () => {
      if (signal.aborted) stop();
      else child.postMessage(request);
    });
  });
}

export async function listDevices(signal: AbortSignal) {
  const reply = await invoke({ type: "devices" }, signal);
  if (reply.type !== "devices")
    throw new Error("Transcription runtime unavailable");
  return reply.devices;
}

export async function transcribe(
  audioPath: string,
  model: Awaited<ReturnType<PodcastModels["verifiedModel"]>>,
  hardware: string,
  signal: AbortSignal,
  onRunning: (device: string) => void,
) {
  if (
    model.id === "faster-whisper-large-v3" &&
    hardware !== "auto" &&
    hardware !== "cpu"
  )
    throw new Error("Unsupported Whisper hardware");
  const request: Run = {
    ...model,
    type: "transcribe",
    audioPath,
    hardware,
  };
  let actual: string | undefined;
  const running = (device: string) => {
    actual = device;
    onRunning(device);
  };
  let reply = await invoke(request, signal, running);
  if (
    hardware === "auto" &&
    actual?.toLowerCase() !== "cpu" &&
    reply.type === "error" &&
    ["device", "inference", "crash"].includes(reply.code)
  ) {
    reply = await invoke({ ...request, hardware: "cpu" }, signal, running);
  }
  signal.throwIfAborted();
  if (reply.type !== "result") throw new Error("Device transcription failed");
  const { result, durationMs } = reply;
  return { ...toTimedTranscript(result, durationMs), durationMs };
}
