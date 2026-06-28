import { createLearningContextTestProbe } from "@lumoralingo/shared";

declare global {
  interface Window {
    __LL_LEARNING_CONTEXT__?: ReturnType<typeof createLearningContextTestProbe>;
  }
}

export function installLearningContextProbeForE2E() {
  if (!import.meta.env.VITE_ENABLE_LEARNING_CONTEXT_PROBE) return;

  Object.defineProperty(window, "__LL_LEARNING_CONTEXT__", {
    value: createLearningContextTestProbe(),
    configurable: true,
  });
}
