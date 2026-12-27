// Windows x64 only. The utility imports this after configuring Koffi and DLL lookup.
import { join } from "node:path";
import koffi from "koffi";

export const SAMPLE_RATE = 16_000;
const MAX_BYTES = 2 * 3600 * SAMPLE_RATE * 4; // Two hours, including codec padding.
const AUDIO = 0xfffffffd; // MF_SOURCE_READER_FIRST_AUDIO_STREAM
const EOS = 0x2;
const TYPE_CHANGED = 0x20;

const system = (name) =>
  koffi.load(join(process.env.SystemRoot, "System32", name));
const ole = system("ole32.dll");
const mf = system("mfplat.dll");
const initialize = ole.func("int CoInitializeEx(void *, uint32_t)");
const uninitialize = ole.func("void CoUninitialize()");
const free = ole.func("void CoTaskMemFree(void *)");
const startup = mf.func("int MFStartup(uint32_t, uint32_t)");
const shutdown = mf.func("int MFShutdown()");
const openFile = mf.func(
  "int MFCreateFile(int, int, int, const char16_t *, _Out_ void **)",
);
const makeReader = system("mfreadwrite.dll").func(
  "int MFCreateSourceReaderFromByteStream(void *, void *, _Out_ void **)",
);
const makeType = mf.func("int MFCreateMediaType(_Out_ void **)");
const setWave = mf.func(
  "int MFInitMediaTypeFromWaveFormatEx(void *, const void *, uint32_t)",
);
const getWave = mf.func(
  "int MFCreateWaveFormatExFromMFMediaType(void *, _Out_ void **, _Out_ uint32_t *, uint32_t)",
);
const copy = system("ntdll.dll").func(
  "void RtlMoveMemory(void *, const void *, size_t)",
);
const driveType = system("kernel32.dll").func(
  "uint32_t GetDriveTypeW(const char16_t *)",
);

function check(hr) {
  if (hr < 0) throw new Error("Media Foundation call failed");
}

// Stable COM vtable slots in mfobjects.h and mfreadwrite.h (including IUnknown).
function method(slot, name, args = "") {
  const proto = koffi.proto(`int MF_${name}(void *${args ? ", " + args : ""})`);
  return (self, ...params) => {
    const table = koffi.decode(self, "void *");
    const fn = koffi.decode(table, slot * 8, "void *");
    const result = koffi.call(fn, proto, self, ...params);
    if (slot !== 2) check(result); // Release returns a reference count.
  };
}
const release = method(2, "Release");
const select = method(4, "SetStreamSelection", "uint32_t, int");
const getType = method(6, "GetCurrentMediaType", "uint32_t, _Out_ void **");
const setType = method(7, "SetCurrentMediaType", "uint32_t, void *, void *");
const read = method(
  9,
  "ReadSample",
  "uint32_t, uint32_t, void *, _Out_ uint32_t *, _Out_ int64_t *, _Out_ void **",
);
const contiguous = method(41, "ConvertToContiguousBuffer", "_Out_ void **");
const lock = method(
  3,
  "Lock",
  "_Out_ void **, _Out_ uint32_t *, _Out_ uint32_t *",
);
const unlock = method(4, "Unlock");

function configure(reader, type) {
  const wave = Buffer.alloc(18); // WAVEFORMATEX, IEEE float, mono, 32 bits.
  wave.writeUInt16LE(3, 0);
  wave.writeUInt16LE(1, 2);
  wave.writeUInt32LE(SAMPLE_RATE, 4);
  wave.writeUInt32LE(SAMPLE_RATE * 4, 8);
  wave.writeUInt16LE(4, 12);
  wave.writeUInt16LE(32, 14);
  check(setWave(type, wave, wave.byteLength));
  select(reader, 0xfffffffe, 0); // Deselect all streams, including video.
  select(reader, AUDIO, 1);
  setType(reader, AUDIO, null, type);
}

// AAC can renegotiate on the first frame. Accept only our requested format.
function verifyFormat(reader) {
  const type = [null],
    wave = [null],
    size = [0];
  getType(reader, AUDIO, type);
  try {
    check(getWave(type[0], wave, size, 0));
    const format = Buffer.from(
      koffi.decode(wave[0], "uint8_t", Math.min(size[0], 40)),
    );
    const tag = format.readUInt16LE(0);
    const float =
      tag === 3 ||
      (tag === 0xfffe &&
        format.toString("hex", 24, 40) === "0300000000001000800000aa00389b71"); // KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
    if (
      !float ||
      format.readUInt16LE(2) !== 1 ||
      format.readUInt32LE(4) !== SAMPLE_RATE ||
      format.readUInt16LE(14) !== 32
    ) {
      throw new Error("Unexpected audio format");
    }
  } finally {
    if (wave[0]) free(wave[0]);
    release(type[0]);
  }
}

function append(buffer, data, used) {
  const ptr = [null],
    capacity = [0],
    size = [0];
  lock(buffer, ptr, capacity, size);
  try {
    const next = used + size[0];
    if (
      !ptr[0] ||
      !size[0] ||
      size[0] > capacity[0] ||
      size[0] % 4 ||
      next > MAX_BYTES
    ) {
      throw new Error("Invalid or oversized PCM");
    }
    if (data.byteLength < next)
      data.resize(Math.min(MAX_BYTES, next + 1024 * 1024));
    // Electron disallows external ArrayBuffers. Copy once, while the sample is locked.
    copy(new Uint8Array(data, used, size[0]), ptr[0], size[0]);
    return next;
  } finally {
    unlock(buffer);
  }
}

function readAll(reader) {
  const data = new ArrayBuffer(0, { maxByteLength: MAX_BYTES });
  let used = 0;
  for (;;) {
    const flags = [0],
      time = [0],
      sample = [null],
      buffer = [null];
    try {
      read(reader, AUDIO, 0, null, flags, time, sample);
      if (flags[0] & ~(EOS | TYPE_CHANGED))
        throw new Error("Stream discontinuity");
      if (!used || flags[0] & TYPE_CHANGED) verifyFormat(reader);
      if (sample[0]) {
        // PTS uses 100 ns ticks. Allow codec priming; reject clock gaps over
        // 100 ms instead of silently shifting all subsequent speech.
        const expected = (used / 4) * (10_000_000 / SAMPLE_RATE);
        if (Math.abs(Number(time[0]) - expected) > 1_000_000)
          throw new Error("Audio timeline mismatch");
        contiguous(sample[0], buffer);
        used = append(buffer[0], data, used);
      }
      if (flags[0] & EOS) break;
      if (!sample[0] && flags[0] !== TYPE_CHANGED)
        throw new Error("Empty sample");
    } finally {
      if (buffer[0]) release(buffer[0]);
      if (sample[0]) release(sample[0]);
    }
  }
  if (!used) throw new Error("Empty audio");
  data.resize(used);
  return new Float32Array(data, 0, used / 4);
}

// Main owns file approval. Do not give Media Foundation a URL or a remote drive.
export function decodePodcast(path) {
  if (
    typeof path !== "string" ||
    !/^[a-z]:[\\/][^:\0]+\.(?:mp3|aac|m4a|mp4|wav|flac|ogg|opus|webm|mpeg|oga)$/i.test(
      path,
    ) ||
    ![2, 3, 5, 6].includes(driveType(path.slice(0, 2) + "\\"))
  ) {
    throw new Error("Local podcast file required");
  }
  const file = [null],
    reader = [null],
    type = [null];
  const hr = initialize(null, 0);
  // Respect an existing single-threaded COM apartment (RPC_E_CHANGED_MODE).
  check(hr >>> 0 === 0x80010106 ? initialize(null, 2) : hr);
  try {
    check(startup(0x20070, 1)); // MFSTARTUP_NOSOCKET
    try {
      check(openFile(1, 0, 0, path, file)); // read-only, must already exist
      check(makeReader(file[0], null, reader));
      check(makeType(type));
      configure(reader[0], type[0]);
      return readAll(reader[0]);
    } finally {
      if (type[0]) release(type[0]);
      if (reader[0]) release(reader[0]);
      if (file[0]) release(file[0]);
      shutdown();
    }
  } finally {
    uninitialize();
  }
}
