import { useSyncExternalStore } from "react";
import { useSettingsStore } from "@lumoralingo/store";
import {
  isFeatureEnabled,
  type FeatureId,
} from "@lumoralingo/shared/feature-release";

const subscribeHydration = (listener: () => void) => {
  const start = useSettingsStore.persist.onHydrate(listener);
  const finish = useSettingsStore.persist.onFinishHydration(listener);
  return () => {
    start();
    finish();
  };
};

export function useFeatureSettingsReady(): boolean {
  return useSyncExternalStore(
    subscribeHydration,
    useSettingsStore.persist.hasHydrated,
  );
}

export function useBetaFeaturesEnabled(): boolean {
  const ready = useFeatureSettingsReady();
  const enabled = useSettingsStore((state) => state.betaFeaturesEnabled);
  return ready && enabled === true;
}

export function useFeatureEnabled(feature: FeatureId): boolean {
  return isFeatureEnabled(feature, useBetaFeaturesEnabled());
}
