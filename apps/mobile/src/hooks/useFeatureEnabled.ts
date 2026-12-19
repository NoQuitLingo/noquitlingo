import { useSyncExternalStore } from "react";
import { useSettingsStore } from "@lumoralingo/store";
import {
  useBetaOptInAvailable,
  useClientPolicyReady,
} from "@lumoralingo/shared/client-policy";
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

export function useBetaFeatureReleaseReady(): boolean {
  const settingsReady = useFeatureSettingsReady();
  const policyReady = useClientPolicyReady();
  return settingsReady && policyReady;
}

export function useBetaFeaturesEnabled(workflowKey?: string): boolean {
  const ready = useFeatureSettingsReady();
  const enabled = useSettingsStore((state) => state.betaFeaturesEnabled);
  const available = useBetaOptInAvailable(
    ready && enabled ? workflowKey : null,
  );
  return ready && available && enabled === true;
}

export function useFeatureEnabled(
  feature: FeatureId,
  workflowKey?: string,
): boolean {
  return isFeatureEnabled(feature, useBetaFeaturesEnabled(workflowKey));
}
