import { gunzipSync, strFromU8 } from "fflate";
import vocab from "./assets/vocab.json";
import { compromiseTagger } from "./vendor/compromise-tagger";
import { MisakiEngine } from "./vendor/engine";
import { Lexicon } from "./vendor/lexicon";
import { growDictionary, type LexiconDict } from "./vendor/lexicon-data";
import {
  parseSpacyTokenizerData,
  spacyTokenizer,
} from "./vendor/spacy-tokenizer";
import { normalizeNanoEnglish } from "./normalize";
import type { NanoEnglishPasses } from "./runtime";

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

/** Synchronous English passes. The platform supplies verified bytes and owns their execution thread. */
export class NanoEnglishLexicon implements NanoEnglishPasses {
  private readonly engine: MisakiEngine;
  private readonly cmu: Record<string, string>;
  private readonly memo = new Map<string, string>();
  private readonly missing = new Set<string>();

  constructor(bytes: Uint8Array) {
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

  missingWords(text: string): string[] {
    this.missing.clear();
    this.engine.phonemize(normalizeNanoEnglish(text));
    return [...this.missing];
  }

  finish(text: string, predictions: [string, string][]): string[] {
    for (const [word, phonemes] of predictions) this.memo.set(word, phonemes);
    this.missing.clear();
    const result = this.engine.phonemize(normalizeNanoEnglish(text));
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
