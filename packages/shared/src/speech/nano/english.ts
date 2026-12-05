import bartConfig from "./assets/g2p-config.json";
import vocab from "./assets/vocab.json";
import {
  int64Tensor,
  throwIfNanoAborted,
  type NanoEnglishPasses,
  type NanoInferenceSession,
  type NanoRuntime,
} from "./runtime";

const symbolIds: Record<string, number> = vocab;

export class NanoEnglishFrontend {
  private readonly graphemes = new Map(
    [...bartConfig.grapheme_chars].flatMap((c, i) =>
      i > 3 ? [[c, i] as const] : [],
    ),
  );
  private readonly phonemes = new Map(
    [...bartConfig.phoneme_chars].flatMap((c, i) =>
      i > 3 ? [[i, c] as const] : [],
    ),
  );
  private bart: Promise<[NanoInferenceSession, NanoInferenceSession]> | null =
    null;

  constructor(
    private readonly lexicon: NanoEnglishPasses,
    private readonly runtime: NanoRuntime,
  ) {}

  private async predict(word: string, signal?: AbortSignal): Promise<string> {
    this.bart ??= Promise.all([
      this.runtime.loadSession("g2pEncoder"),
      this.runtime.loadSession("g2pDecoder"),
    ]).catch((error) => {
      this.bart = null;
      throw error;
    });
    const [encoder, decoder] = await this.bart;
    throwIfNanoAborted(signal);
    let result = "";
    const max = bartConfig.max_position_embeddings;
    for (let start = 0; start < word.length; start += max - 2) {
      const letters = [...word.slice(start, start + max - 2)];
      const inputIds = [
        1,
        ...letters.map((c) => {
          const id = this.graphemes.get(c);
          if (id === undefined) throw new Error("Unsupported English spelling");
          return id;
        }),
        2,
      ];
      const mask = int64Tensor(inputIds.map(() => 1));
      const encoded = await encoder.run({
        input_ids: int64Tensor(inputIds),
        attention_mask: mask,
      });
      throwIfNanoAborted(signal);
      const hidden = encoded.last_hidden_state;
      if (!hidden || !(hidden.data instanceof Float32Array))
        throw new Error("Unexpected English encoder output");
      const ids: number[] = [bartConfig.decoder_start_token_id];
      for (let step = 1; step < max; step++) {
        throwIfNanoAborted(signal);
        let next = bartConfig.eos_token_id;
        if (step < max - 1) {
          const decoded = await decoder.run({
            encoder_attention_mask: mask,
            input_ids: int64Tensor(ids),
            encoder_hidden_states: hidden,
          });
          throwIfNanoAborted(signal);
          const logits = decoded.logits;
          if (!logits || !(logits.data instanceof Float32Array))
            throw new Error("Unexpected English decoder output");
          const width = logits.dims.at(-1)!;
          const offset = (ids.length - 1) * width;
          let best = -Infinity;
          for (let i = 0; i < width; i++) {
            const score = logits.data[offset + i];
            if (!Number.isFinite(score))
              throw new Error("Invalid English decoder output");
            if (score > best) {
              best = score;
              next = i;
            }
          }
        }
        ids.push(next);
        if (next === bartConfig.eos_token_id) break;
      }
      result += ids.map((id) => this.phonemes.get(id) ?? "").join("");
    }
    return result.replace(/ɾ/g, "T").replace(/ʔ/g, "t");
  }

  /** Calls are serialized by NanoSpeechEngine; ONNX predictions stay on their owning runtime. */
  async phonemize(text: string, signal?: AbortSignal): Promise<string[]> {
    throwIfNanoAborted(signal);
    const missing = await this.lexicon.missingWords(text);
    const predictions: [string, string][] = [];
    for (const word of missing) {
      throwIfNanoAborted(signal);
      predictions.push([word, await this.predict(word, signal)]);
    }
    throwIfNanoAborted(signal);
    return this.lexicon.finish(text, predictions);
  }
}

export function nanoInputIds(phonemes: string): number[] {
  return [0, ...[...phonemes].map((c) => symbolIds[c]), 10, 0];
}
