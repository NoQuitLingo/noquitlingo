import type {
  LearningContextAIPayloadBudget,
  LearningContextLimits,
} from "./types";

export const MAX_READING_RECENT_LOOKUPS = 3;

export const DEFAULT_LEARNING_CONTEXT_LIMITS: LearningContextLimits = {
  recentEvents: 30,
  derivedSignals: 6,
  dashboardContinueItems: 5,
  dashboardSourcePreviews: 8,
  readingSentences: 10,
  mediaSegments: 7,
  textFieldChars: 600,
  aiPayloadTextChars: 4000,
  genericArrayItems: 50,
};

export const DEFAULT_AI_PAYLOAD_BUDGET: LearningContextAIPayloadBudget = {
  totalTextChars: 4000,
  activeSurfaceChars: 2200,
  companionSurfaceChars: 800,
  routeAndNavChars: 500,
  recentEventsChars: 500,
};

export const UNSAFE_LEARNING_CONTEXT_KEY_PATTERN =
  /authorization|access[_-]?token|refresh[_-]?token|token|cookie|password|secret|raw[_-]?html|raw[_-]?api|full[_-]?text|full[_-]?transcript|base64|binary|blob|image[_-]?data|ocr[_-]?raw/i;

export function mergeLearningContextLimits(
  limits: Partial<LearningContextLimits> = {},
): LearningContextLimits {
  return {
    ...DEFAULT_LEARNING_CONTEXT_LIMITS,
    ...limits,
  };
}
