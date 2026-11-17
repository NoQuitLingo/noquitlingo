import type { NanoVoiceId } from "@lumoralingo/shared/speech/nano/catalog";
import type { NanoPreparationPhase } from "@lumoralingo/shared/speech/nano/preparation";

export type NanoSpeechRequest =
  | { type: "prepare"; id: number }
  | { type: "synthesize"; id: number; text: string; voice: NanoVoiceId }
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
  | { type: "result"; id: number; wav: ArrayBuffer }
  | {
      type: "error";
      id: number;
      aborted: boolean;
      fatal: boolean;
      assetUnavailable: boolean;
    };
