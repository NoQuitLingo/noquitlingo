import type { NanoVoiceId } from "@noquitlingo/shared/speech/nano/catalog";
import type { NanoPreparationPhase } from "@noquitlingo/shared/speech/nano/preparation";

export type NanoSpeechRequest =
  | { type: "prepare"; id: number }
  | { type: "warmup" }
  | {
      type: "synthesize";
      id: number;
      text: string;
      voice: NanoVoiceId;
      learningLanguage: string;
    }
  | { type: "cancel"; id: number };
export type NanoSpeechResponse =
  | {
      type: "progress";
      id: number;
      completedBytes: number;
      phase: NanoPreparationPhase;
    }
  | { type: "prepared"; id: number; persistent: boolean }
  | { type: "preparation-error"; id: number }
  | { type: "warmup-error"; assetUnavailable: boolean }
  | { type: "result"; id: number; wav: ArrayBuffer }
  | {
      type: "error";
      id: number;
      aborted: boolean;
      fatal: boolean;
      assetUnavailable: boolean;
    };
