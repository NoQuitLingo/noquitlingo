/** Kitten TTS 2 Nano English catalog, pinned to the model's own voice pack. */
export const NANO_LANGUAGE = "en";
export const NANO_VOICES = [
  { id: "eleanor", name: "Eleanor" },
  { id: "martha", name: "Martha" },
  { id: "serena", name: "Serena" },
  { id: "iris", name: "Iris" },
  { id: "grace", name: "Grace" },
  { id: "edith", name: "Edith" },
  { id: "otis", name: "Otis" },
  { id: "vincent", name: "Vincent" },
  { id: "max", name: "Max" },
  { id: "danny", name: "Danny" },
] as const;
export type NanoVoiceId = (typeof NANO_VOICES)[number]["id"];
export const DEFAULT_NANO_VOICE: NanoVoiceId = "eleanor";
export function isNanoVoice(value: unknown): value is NanoVoiceId {
  return NANO_VOICES.some((voice) => voice.id === value);
}

export const NANO_ENGLISH_FRONTEND = {
  bytes: 2_259_272,
  sha256: "475c43cb818ee6156351a9c7e97c0e81486ff5c52f7d9fd5deb7bc967cccdae0",
} as const;

const NANO_REVISION = "54526b8d8e45333cd720d3a082c106aacf416064";
const BART_REVISION = "8b1b23a6cc963e228bd5ae599a9b3043658288b6";
const nanoRoot = `https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/${NANO_REVISION}`;
const bartRoot = `https://huggingface.co/konecth/graphemes_to_phonemes_en_us_onnx/resolve/${BART_REVISION}/onnx`;
export const NANO_ARTIFACTS = {
  acoustic: {
    url: `${nanoRoot}/kitten_tts_2_nano_en.onnx`,
    filename: `kitten-nano-en-${NANO_REVISION}.onnx`,
    bytes: 17_364_795,
    sha256: "3a63a18b3f5cb1dbd99d7f53cb60fdb995e23a21e98d21f9f32d378668dab98e",
  },
  voices: {
    url: `${nanoRoot}/voices_en.npz`,
    filename: `kitten-nano-voices-en-${NANO_REVISION}.npz`,
    bytes: 5_224_846,
    sha256: "8dd673489b0130f23dd32d8c8b7cd49cf454cad029eaa6f0cd8c0f386c374e3e",
  },
  g2pEncoder: {
    url: `${bartRoot}/encoder_model.onnx`,
    filename: `kitten-nano-g2p-encoder-${BART_REVISION}.onnx`,
    bytes: 1_414_890,
    sha256: "5419f10161ea94c960c24890b4a125f44295d80ed56dd80a43e3d90dd75e01ae",
  },
  g2pDecoder: {
    url: `${bartRoot}/decoder_model.onnx`,
    filename: `kitten-nano-g2p-decoder-${BART_REVISION}.onnx`,
    bytes: 1_750_816,
    sha256: "c091bca25466cf3c29b2c720c804774e26e9244b856f1c92c08308ac54d5201e",
  },
} as const;
export type NanoArtifactId = keyof typeof NANO_ARTIFACTS;
export type NanoModelId = Exclude<NanoArtifactId, "voices">;
