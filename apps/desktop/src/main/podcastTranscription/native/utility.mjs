// Single-use Electron utility. Main owns paths, cancellation and process lifetime.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import {
  hardwareId,
  isLocalPath,
  supportsModel,
  transcriberDevices,
  transcriberTarget,
} from "./platform.mjs";
import { fileURLToPath } from "node:url";
import { recognizePodcast } from "./inference.mjs";
import { whisper } from "./whisper.mjs";

const port = process.parentPort;
const isModelPath = (value) =>
  isLocalPath(value) &&
  /\.(gguf|bin|json|safetensors|tiktoken|onnx)$/i.test(value);

function prepareWindows(koffi, provider) {
  const kernel = koffi.load("kernel32.dll");
  const restrict = kernel.func("int SetDefaultDllDirectories(uint32_t)");
  const add = kernel.func("void *AddDllDirectory(const char16_t *)");
  // LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS; never PATH/CWD.
  if (!restrict(0x800 | 0x400) || !add(provider)) throw new Error("DLL search");

  // Older CRTs can crash inside backend initialization before JS can catch it.
  const system = join(process.env.SystemRoot, "System32");
  const version = koffi.load(join(system, "version.dll"));
  const size = version.func(
    "uint32_t GetFileVersionInfoSizeW(const char16_t *, void *)",
  );
  const read = version.func(
    "int GetFileVersionInfoW(const char16_t *, uint32_t, uint32_t, void *)",
  );
  const query = version.func(
    "int VerQueryValueW(const void *, const char16_t *, _Out_ void **, _Out_ uint32_t *)",
  );
  const loaded = kernel.func("void *GetModuleHandleW(const char16_t *)");
  const filename = kernel.func(
    "uint32_t GetModuleFileNameW(void *, void *, uint32_t)",
  );
  for (const name of [
    "msvcp140.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ]) {
    const file = join(system, name);
    const handle = loaded(name);
    if (handle) {
      const path = Buffer.alloc(65536);
      const length = filename(handle, path, path.length / 2);
      const loadedPath = path
        .toString("utf16le", 0, length * 2)
        .replace(/^\\\\\?\\/, "");
      if (loadedPath.toLowerCase() !== file.toLowerCase())
        throw new Error("Unexpected CRT");
    }
    const info = Buffer.alloc(size(file, null));
    const fixed = [null],
      bytes = [0];
    if (
      !info.length ||
      !read(file, 0, info.length, info) ||
      !query(info, "\\", fixed, bytes) ||
      bytes[0] < 12
    ) {
      throw new Error("Missing CRT");
    }
    // VS_FIXEDFILEINFO: signature, structure version, file version (major:minor).
    const offset = Number(fixed[0] - koffi.address(info));
    if (
      info.readUInt32LE(offset) !== 0xfeef04bd ||
      info.readUInt32LE(offset + 8) < ((14 << 16) | 40)
    ) {
      throw new Error("VC++ x64 14.40 required");
    }
  }
}

async function loadEngine() {
  const target = transcriberTarget(process.platform, process.arch);
  if (
    !target ||
    process.env.TRANSCRIBE_LIBRARY ||
    process.env.GGML_BACKEND_PATH
  ) {
    throw new Error("Invalid runtime");
  }
  const modules = join(import.meta.dirname, "node_modules");
  for (const name of ["transcribe-cpp", "koffi"]) {
    const entry = fileURLToPath(import.meta.resolve(name));
    if (!realpathSync.native(entry).startsWith(join(modules, name) + sep))
      throw new Error("Unexpected binding");
  }
  const required = [
    target.decoder,
    join("node_modules", target.koffi, target.binary),
  ];
  if (process.platform === "win32")
    required.push(
      "qwen-aligner.dll",
      "podcast-whisper.dll",
      "node_modules/onnxruntime-node",
      "node_modules/onnxruntime-common",
    );
  for (const file of required) {
    const local = join(import.meta.dirname, file);
    if (realpathSync.native(local) !== local)
      throw new Error("Redirected native dependency");
  }
  // Its import configures Koffi's worker stack. This MUST precede any koffi.load,
  // including kernel32 and the decoder. No ASR DLL loads until version() below.
  const engine = await import("transcribe-cpp");
  const { default: koffi } = await import("koffi");
  const provider = join(modules, target.provider);
  if (realpathSync.native(engine.artifactDir()) !== provider)
    throw new Error("Unexpected provider");
  // ggml scans this folder. Refuse stale backend libraries or redirected entries.
  const { files } = JSON.parse(
    readFileSync(join(provider, "package.json"), "utf8"),
  );
  for (const entry of readdirSync(provider, { withFileTypes: true })) {
    if (
      entry.isSymbolicLink() ||
      (/\.(?:dll|dylib|so(?:\.\d+)*)$/i.test(entry.name) &&
        !files.includes(entry.name))
    )
      throw new Error("Unexpected native module");
  }
  if (process.platform === "win32") prepareWindows(koffi, provider);
  engine.setLogHandler(null);
  if (engine.version().version !== "0.6.0")
    throw new Error("Unexpected engine");
  return { engine, koffi };
}

function deviceName(device) {
  return device.deviceType === "cpu"
    ? "CPU"
    : device.description || device.name || "GPU";
}

port.once("message", async ({ data }) => {
  let code = "runtime";
  try {
    const { engine, koffi } = await loadEngine();
    const devices = await engine.getAvailableBackendsAsync();
    const { exact, auto } = transcriberDevices(process.platform, devices);
    if (data?.type === "devices") {
      const gpus = [];
      for (const [id, device] of exact) {
        if (device && id !== "cpu") gpus.push({ id, name: deviceName(device) });
      }
      port.postMessage({ type: "devices", devices: gpus });
      return;
    }
    if (
      data?.type !== "transcribe" ||
      !supportsModel(process.platform, data.id) ||
      !isModelPath(data.modelPath) ||
      !Object.values(data.dependencies).every(isModelPath)
    ) {
      throw new Error("Invalid job");
    }
    const { audioPath, modelPath } = data;
    const hardware = data.hardware === "auto" ? auto : data.hardware;
    const device = exact.get(hardware);
    if (hardware !== "auto" && !device) {
      port.postMessage({ type: "error", code: "device" });
      return;
    }
    code = "decode";
    const { decodePodcast, SAMPLE_RATE } = await import("./decode.mjs");
    const pcm = decodePodcast(audioPath);
    code = "runtime";
    if (data.id === "faster-whisper-large-v3") {
      if (
        !modelPath.endsWith(".model.bin") ||
        (hardware !== "auto" && hardware !== "cpu")
      )
        throw new Error("Invalid Whisper request");
      port.postMessage({ type: "running", device: "CPU" });
      code = "inference";
      const result = await whisper(engine, koffi, pcm, data);
      port.postMessage({
        type: "result",
        durationMs: Math.ceil((pcm.length * 1000) / SAMPLE_RATE),
        result,
      });
      return;
    }
    const options = hardware === "auto" ? { backend: "auto" } : { device };
    const model = await engine.TranscribeModel.load(modelPath, options).catch(
      (error) => {
        // Main owns automatic retries; a corrupt model is not a device failure.
        if (
          error instanceof engine.BackendError ||
          error instanceof engine.OutOfMemory
        )
          code = "device";
        throw error;
      },
    );
    let result;
    try {
      code = "device";
      const actual = model.device;
      if (device && hardwareId(actual) !== hardware)
        throw new Error("Device changed");
      port.postMessage({ type: "running", device: deviceName(actual) });
      code = "inference";
      result = await recognizePodcast(koffi, model, pcm, data);
    } finally {
      model.dispose();
    }
    port.postMessage({
      type: "result",
      durationMs: Math.ceil((pcm.length * 1000) / SAMPLE_RATE),
      result,
    });
  } catch {
    // No exception strings, paths, native logs or partial transcripts cross IPC.
    port.postMessage({ type: "error", code });
  }
});
