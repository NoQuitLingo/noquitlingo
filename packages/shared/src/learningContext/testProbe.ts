import { serializeLearningContextForAI } from "./serialize";
import {
  clearLearningContextForTest,
  getLearningContextSnapshot,
} from "./store";

export function createLearningContextTestProbe() {
  return {
    snapshot: () => getLearningContextSnapshot(),
    aiPayload: () =>
      serializeLearningContextForAI(getLearningContextSnapshot()),
    clear: () => clearLearningContextForTest(),
  };
}
