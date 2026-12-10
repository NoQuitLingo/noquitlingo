import { createWorkletRuntime, runOnRuntimeAsync } from "react-native-worklets";
import type { NanoEnglishPasses } from "@lumoralingo/shared/speech/nano";
import type { NanoEnglishLexicon } from "@lumoralingo/shared/speech/nano/english-lexicon";

/** The worker owns the tables for this engine's lifetime. ONNX stays on its
 * native adapter; only the lexical passes, not async inference, are worklets. */
export async function openNativeNanoEnglish(
  bytes: Uint8Array,
): Promise<NanoEnglishPasses> {
  const { open, missingWords, finish } =
    require("../../.expo/nano-english-worklet") as Pick<
      NanoEnglishLexicon,
      "missingWords" | "finish"
    > & { open(bytes: Uint8Array): void };
  const worker = createWorkletRuntime({ name: "Nano English" });
  await runOnRuntimeAsync(worker, open, bytes);
  return {
    missingWords: (text) => runOnRuntimeAsync(worker, missingWords, text),
    finish: (text, predictions) =>
      runOnRuntimeAsync(worker, finish, text, predictions),
  };
}
