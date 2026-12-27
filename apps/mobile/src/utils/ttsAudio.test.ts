import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  synthesizeMock,
  createAudioPlayerMock,
  expoFetchMock,
  fileCreateMock,
  fileDeleteMock,
  fileOpenMock,
  fileWriteBytesMock,
  fileCloseMock,
} = vi.hoisted(() => ({
  synthesizeMock: vi.fn(),
  createAudioPlayerMock: vi.fn(),
  expoFetchMock: vi.fn(),
  fileCreateMock: vi.fn(),
  fileDeleteMock: vi.fn(),
  fileOpenMock: vi.fn(),
  fileWriteBytesMock: vi.fn(),
  fileCloseMock: vi.fn(),
}));

vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  speechSynthesisApi: { synthesize: synthesizeMock },
}));

vi.mock("expo/fetch", () => ({
  fetch: expoFetchMock,
}));

vi.mock("expo-file-system", () => ({
  File: class MockFile {
    uri: string;
    exists = true;

    constructor(_directory: unknown, name: string) {
      this.uri = `file:///cache/${name}`;
    }

    create = fileCreateMock;
    delete = fileDeleteMock;
    open = fileOpenMock;
  },
  FileMode: { WriteOnly: "w" },
  Paths: { cache: "file:///cache/" },
}));

vi.mock("expo-audio", () => ({
  createAudioPlayer: createAudioPlayerMock,
}));

import {
  playAuthenticatedTts,
  stopTtsPlayback,
  TtsPlaybackSession,
} from "./ttsAudio";

function createPlayer() {
  return {
    addListener: vi.fn(() => ({ remove: vi.fn() })),
    pause: vi.fn(),
    play: vi.fn(),
    remove: vi.fn(),
  };
}

describe("mobile ttsAudio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fileOpenMock.mockReturnValue({
      writeBytes: fileWriteBytesMock,
      close: fileCloseMock,
    });
  });

  it("streams the authenticated response into a bounded temporary audio file", async () => {
    const player = createPlayer();
    createAudioPlayerMock.mockReturnValue(player);
    synthesizeMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "audio/wav" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          controller.enqueue(new Uint8Array([2]));
          controller.close();
        },
      }),
    });

    const result = await playAuthenticatedTts(" hello ", null);

    expect(synthesizeMock).toHaveBeenCalledWith(
      { text: "hello" },
      { fetchImplementation: expoFetchMock, signal: undefined },
    );
    expect(fileCreateMock).toHaveBeenCalledWith({
      intermediates: true,
      overwrite: false,
    });
    expect(fileOpenMock).toHaveBeenCalledWith("w");
    expect(fileWriteBytesMock).toHaveBeenNthCalledWith(1, new Uint8Array([1]));
    expect(fileWriteBytesMock).toHaveBeenNthCalledWith(2, new Uint8Array([2]));
    expect(fileCloseMock).toHaveBeenCalledTimes(1);
    expect(createAudioPlayerMock).toHaveBeenCalledWith(
      { uri: expect.stringMatching(/^file:\/\/\/cache\/tts_.*\.wav$/) },
      { updateInterval: 500 },
    );
    expect(player.play).toHaveBeenCalledTimes(1);

    await stopTtsPlayback(result);

    expect(player.pause).toHaveBeenCalledTimes(1);
    expect(player.remove).toHaveBeenCalledTimes(1);
    expect(fileDeleteMock).toHaveBeenCalledTimes(1);
  });

  it("cancels and deletes a stream before writing a chunk beyond the byte bound", async () => {
    const cancel = vi.fn(async () => undefined);
    const read = vi.fn().mockResolvedValueOnce({
      done: false,
      value: { byteLength: 32 * 1024 * 1024 + 1 },
    });
    synthesizeMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "audio/mpeg" },
      body: { getReader: () => ({ read, cancel }) },
    });

    await expect(playAuthenticatedTts("hello", null)).rejects.toThrow(
      "TTS audio response is too large",
    );

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fileWriteBytesMock).not.toHaveBeenCalled();
    expect(fileCloseMock).toHaveBeenCalledTimes(1);
    expect(fileDeleteMock).toHaveBeenCalledTimes(1);
    expect(createAudioPlayerMock).not.toHaveBeenCalled();
  });

  it("does not create a file for a stable synthesis API error", async () => {
    synthesizeMock.mockRejectedValue(
      Object.assign(new Error("Speech synthesis is disabled"), {
        code: "synthesis_disabled",
      }),
    );

    await expect(playAuthenticatedTts("hello", null)).rejects.toThrow(
      "Speech synthesis is disabled",
    );

    expect(fileCreateMock).not.toHaveBeenCalled();
    expect(createAudioPlayerMock).not.toHaveBeenCalled();
  });

  it("cancels a malformed streaming PCM response", async () => {
    const cancel = vi.fn(async () => undefined);
    synthesizeMock.mockResolvedValue({
      headers: { get: () => "audio/x-pcm" },
      body: { cancel },
    });

    await expect(playAuthenticatedTts("hello", null)).rejects.toThrow(
      "The speech service returned invalid audio metadata.",
    );

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fileCreateMock).not.toHaveBeenCalled();
  });

  it("passes AbortSignal through the streaming fetch", async () => {
    const controller = new AbortController();
    const player = createPlayer();
    createAudioPlayerMock.mockReturnValue(player);
    synthesizeMock.mockResolvedValue({
      headers: { get: () => "audio/mpeg" },
      body: new ReadableStream({
        start(streamController) {
          streamController.enqueue(new Uint8Array([1]));
          streamController.close();
        },
      }),
    });

    await playAuthenticatedTts("hello", null, {}, controller.signal);

    expect(synthesizeMock).toHaveBeenCalledWith(
      { text: "hello" },
      { fetchImplementation: expoFetchMock, signal: controller.signal },
    );
  });

  it("streams PCM behind a WAV header and patches its final data length", async () => {
    const player = createPlayer();
    const fileHandle = {
      offset: 0,
      writeBytes: fileWriteBytesMock,
      close: fileCloseMock,
    };
    fileWriteBytesMock.mockImplementation((bytes: Uint8Array) => {
      fileHandle.offset += bytes.byteLength;
    });
    fileOpenMock.mockReturnValue(fileHandle);
    createAudioPlayerMock.mockReturnValue(player);
    synthesizeMock.mockResolvedValue({
      headers: {
        get(name: string) {
          return (
            {
              "content-type": "audio/x-pcm",
              "x-noquitlingo-audio-sample-rate-hz": "24000",
              "x-noquitlingo-audio-channels": "1",
            }[name.toLowerCase()] ?? null
          );
        },
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
          controller.close();
        },
      }),
    });

    await playAuthenticatedTts("hello", null);

    expect(fileWriteBytesMock).toHaveBeenCalledTimes(3);
    expect(fileWriteBytesMock.mock.calls[0][0]).toHaveLength(44);
    expect(fileWriteBytesMock.mock.calls[1][0]).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
    const finalHeader = fileWriteBytesMock.mock.calls[2][0] as Uint8Array;
    expect(new TextDecoder().decode(finalHeader.slice(0, 4))).toBe("RIFF");
    expect(new DataView(finalHeader.buffer).getUint32(40, true)).toBe(4);
    expect(fileHandle.offset).toBe(44);
    expect(createAudioPlayerMock).toHaveBeenCalledWith(
      { uri: expect.stringMatching(/\.wav$/) },
      { updateInterval: 500 },
    );
  });

  it("a playback session aborts an in-flight request on stop", async () => {
    let capturedSignal: AbortSignal | undefined;
    synthesizeMock.mockImplementation(
      (_request, options: { signal?: AbortSignal }) => {
        capturedSignal = options.signal;
        return new Promise(() => undefined);
      },
    );

    const session = new TtsPlaybackSession();
    void session.play("hello");
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());

    await session.stop();

    expect(capturedSignal?.aborted).toBe(true);
  });

  it("a rapid replay starts only the newest mobile request", async () => {
    const player = createPlayer();
    createAudioPlayerMock.mockReturnValue(player);
    synthesizeMock.mockResolvedValue({
      headers: { get: () => "audio/wav" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          controller.close();
        },
      }),
    });
    const session = new TtsPlaybackSession();

    const first = session.play("first");
    const second = session.play("second");

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(second).resolves.toBe(player);
    expect(synthesizeMock).toHaveBeenCalledTimes(1);
    expect(synthesizeMock).toHaveBeenCalledWith(
      { text: "second" },
      expect.objectContaining({ fetchImplementation: expoFetchMock }),
    );
  });

  it("removes a partial temporary file when writing fails", async () => {
    synthesizeMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "audio/mpeg" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.close();
        },
      }),
    });
    fileWriteBytesMock.mockImplementationOnce(() => {
      throw new Error("disk full");
    });

    await expect(playAuthenticatedTts("hello", null)).rejects.toThrow(
      "disk full",
    );

    expect(fileCloseMock).toHaveBeenCalledTimes(1);
    expect(fileDeleteMock).toHaveBeenCalledTimes(1);
    expect(createAudioPlayerMock).not.toHaveBeenCalled();
  });
});
