import {
  isFeatureEnabled,
  type FeatureId,
} from "@lumoralingo/shared/feature-release";
import { useBetaOptInAvailable } from "@lumoralingo/shared/client-policy";
import { useGlobalState } from "../context/GlobalContext";

export function useBetaFeaturesEnabled(workflowKey?: string): boolean {
  const { settings } = useGlobalState().state;
  const betaOptInAvailable = useBetaOptInAvailable(
    settings.betaFeaturesEnabled ? workflowKey : null,
  );
  return betaOptInAvailable && settings.betaFeaturesEnabled === true;
}

export function useFeatureEnabled(
  feature: FeatureId,
  workflowKey?: string,
): boolean {
  return isFeatureEnabled(feature, useBetaFeaturesEnabled(workflowKey));
}
