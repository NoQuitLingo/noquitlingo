import {
  clearCurrentActivityForTest,
  getCurrentActivityContext,
} from "./store";
import { serializeCurrentActivityContext } from "./serialize";
import type { CurrentActivityContextV1 } from "./types";

export interface CurrentActivityTestProbe {
  getContext: () => CurrentActivityContextV1;
  getSerializedContext: () => CurrentActivityContextV1;
  clear: () => void;
}

export function createCurrentActivityTestProbe(): CurrentActivityTestProbe {
  return Object.freeze({
    getContext: getCurrentActivityContext,
    getSerializedContext: () =>
      serializeCurrentActivityContext(getCurrentActivityContext()),
    clear: clearCurrentActivityForTest,
  });
}
