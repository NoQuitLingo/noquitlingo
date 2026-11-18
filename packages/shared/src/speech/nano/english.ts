import { gunzipSync, strFromU8 } from "fflate";
import bartConfig from "./assets/g2p-config.json";
import vocab from "./assets/vocab.json";
import { NANO_ENGLISH_FRONTEND } from "./catalog";
import { compromiseTagger } from "./vendor/compromise-tagger";
import { MisakiEngine } from "./vendor/engine";
import { Lexicon } from "./vendor/lexicon";
import { growDictionary, type LexiconDict } from "./vendor/lexicon-data";
import {
  parseSpacyTokenizerData,
  spacyTokenizer,
} from "./vendor/spacy-tokenizer";
import { normalizeNanoEnglish } from "./normalize";
import {
  int64Tensor,
  throwIfNanoAborted,
  verifyNanoArtifact,
  type NanoInferenceSession,
  type NanoRuntime,
} from "./runtime";

interface FrontendData {
  golds: LexiconDict;
  silvers: LexiconDict;
  tokenizer: unknown;
  cmu: Record<string, string>;
}
const V1_FOLDS: Record<string, string> = {
  "\u032a": "",
  "\u0329": "",
  "\u030d": "",
  "\u032f": "",
  ɭ: "l",
  ɫ: "l",
  ɵ: "ø",
  ε: "ɛ",
  "\u0005": "",
  "\u0006": "",
  "\u0007": "",
  "\u0008": "",
  "{": "",
  "}": "",
  "[": "",
  "]": "",
  "¿": "",
  "¡": "",
  "\u202f": " ",
};
const TRANSLIT: Record<string, string> = {
  ø: "o",
  Ø: "O",
  ß: "ss",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
  ł: "l",
  Ł: "L",
  đ: "d",
  Đ: "D",
  "’": "'",
};
const DIGITS = "zero one two three four five six seven eight nine".split(" ");
const MAX_PHONEMES = 350;
const MAX_MEMO = 512;
const symbolIds: Record<string, number> = vocab;

function chunks(phonemes: string): string[] {
  const result: string[] = [];
  let remaining = phonemes.trim();
  while (remaining.length > MAX_PHONEMES) {
    const sentence = [
      ...remaining.slice(0, MAX_PHONEMES).matchAll(/[.!?…]\s+/g),
    ].at(-1);
    const space = remaining.lastIndexOf(" ", MAX_PHONEMES);
    const cut = sentence
      ? sentence.index! + sentence[0].trimEnd().length
      : space > 0
        ? space
        : MAX_PHONEMES;
    result.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) result.push(remaining);
  return result;
}

/** Portable Misaki lexicon/POS/tokenizer + the reference CMU/BART fallback. No Python or system TTS. */
export class NanoEnglishFrontend {
  private readonly engine: MisakiEngine;
  private readonly cmu: Record<string, string>;
  private readonly memo = new Map<string, string>();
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
  private missing = new Set<string>();
  private bart: Promise<[NanoInferenceSession, NanoInferenceSession]> | null =
    null;

  constructor(
    bytes: Uint8Array,
    private readonly runtime: NanoRuntime,
  ) {
    verifyNanoArtifact(NANO_ENGLISH_FRONTEND, bytes);
    const data = JSON.parse(strFromU8(gunzipSync(bytes))) as FrontendData;
    this.cmu = data.cmu;
    const tokenizer = spacyTokenizer(parseSpacyTokenizerData(data.tokenizer));
    const tagger = compromiseTagger();
    this.engine = new MisakiEngine({
      lexicon: new Lexicon({
        golds: growDictionary(data.golds),
        silvers: growDictionary(data.silvers),
      }),
      analyze: (text) => {
        const tokens = tokenizer.tokenize(text);
        const tags = tagger.tag(text, tokens);
        return tokens.map((token, i) => ({ ...token, tag: tags[i] ?? "" }));
      },
      fallback: (token) => this.fallback(token.text),
      unk: "",
    });
  }

  private lookup(word: string): string | null {
    const lower = word.toLowerCase();
    if (Object.hasOwn(this.cmu, lower)) return this.cmu[lower];
    if (lower.endsWith("'s") && Object.hasOwn(this.cmu, lower.slice(0, -2))) {
      const stem = this.cmu[lower.slice(0, -2)];
      const last = stem.at(-1) ?? "";
      return (
        stem +
        ("ptkfθ".includes(last) ? "s" : "szʃʒʧʤ".includes(last) ? "ᵻz" : "z")
      );
    }
    if (word.includes("-")) {
      const parts = word
        .split("-")
        .filter(Boolean)
        .map((part) => this.lookup(part));
      if (parts.length && parts.every((part) => part !== null))
        return parts.join(" ");
    }
    return this.memo.get(word) ?? null;
  }

  private fallback(text: string): string | null {
    const normalized = [...text]
      .map((c) => TRANSLIT[c] ?? c)
      .join("")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "");
    const pieces = normalized.match(/\d+|[A-Za-z'.-]+/g) ?? [];
    const output: string[] = [];
    let complete = true;
    for (const piece of pieces) {
      const words = /^\d+$/.test(piece)
        ? [...piece].map((d) => DIGITS[+d])
        : [piece.replace(/^['.-]+|['.-]+$/g, "")];
      for (const word of words) {
        if (!word) continue;
        const found = this.lookup(word);
        if (found === null) {
          this.missing.add(word);
          complete = false;
        } else output.push(found);
      }
    }
    return complete && output.length ? output.join(" ") : null;
  }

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

  /** Calls are serialized by NanoSpeechEngine; a second pass resolves asynchronous OOV predictions. */
  async phonemize(text: string, signal?: AbortSignal): Promise<string[]> {
    throwIfNanoAborted(signal);
    const normalized = normalizeNanoEnglish(text);
    this.missing = new Set();
    this.engine.phonemize(normalized);
    for (const word of this.missing) {
      throwIfNanoAborted(signal);
      this.memo.set(word, await this.predict(word, signal));
    }
    throwIfNanoAborted(signal);
    this.missing = new Set();
    const result = this.engine.phonemize(normalized);
    let phonemes = result.phonemes;
    for (const [from, to] of Object.entries(V1_FOLDS))
      phonemes = phonemes.split(from).join(to);
    // Same vocabulary coverage gate as the reference English frontend.
    phonemes = [...phonemes]
      .filter((c) => Object.hasOwn(symbolIds, c))
      .join("");
    while (this.memo.size > MAX_MEMO)
      this.memo.delete(this.memo.keys().next().value!);
    const parts = chunks(phonemes);
    if (!parts.length || this.missing.size)
      throw new Error("No pronounceable English text");
    return parts;
  }
}

export function nanoInputIds(phonemes: string): number[] {
  return [0, ...[...phonemes].map((c) => symbolIds[c]), 10, 0];
}
