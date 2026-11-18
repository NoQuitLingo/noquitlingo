import { useSyncExternalStore } from "react";
import type {
  NanoPreparationController,
  NanoPreparationSnapshot,
  NanoPreparationStatus,
} from "./preparation";

export function useNanoPreparation(
  controller: NanoPreparationController,
): NanoPreparationSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
}
/** Pronunciation controls need phase changes, not every byte-progress render. */
export function useNanoPreparationStatus(
  controller: NanoPreparationController,
): NanoPreparationStatus {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getStatus,
    controller.getStatus,
  );
}
