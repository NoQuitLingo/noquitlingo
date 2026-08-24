import { useEffect, useSyncExternalStore } from "react";
import {
  getLearningContextSnapshot,
  removeLearningContextSource,
  subscribeLearningContext,
  upsertLearningContextSource,
} from "./store";
import type {
  LearningContextAttention,
  LearningContextRole,
  LearningContextSnapshot,
  LearningContextSurface,
} from "./types";

export type LearningContextSourceInput =
  | LearningContextSurface
  | {
      surface: LearningContextSurface;
      role?: LearningContextRole;
      attention?: LearningContextAttention;
      domain?: string;
      signature?: string;
    }
  | null
  | undefined;

export function useLearningContextSnapshot(): LearningContextSnapshot {
  return useSyncExternalStore(
    subscribeLearningContext,
    getLearningContextSnapshot,
    getLearningContextSnapshot,
  );
}

export function useLearningContextSource(
  ownerId: string,
  input: LearningContextSourceInput,
): void {
  useEffect(() => {
    if (!input) {
      removeLearningContextSource(ownerId);
      return;
    }

    upsertLearningContextSource(ownerId, input);
  }, [ownerId, input]);

  useEffect(() => {
    return () => {
      removeLearningContextSource(ownerId);
    };
  }, [ownerId]);
}
