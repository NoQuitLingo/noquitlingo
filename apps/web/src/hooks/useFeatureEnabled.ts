import {
  isFeatureEnabled,
  type FeatureId,
} from "@lumoralingo/shared/feature-release";
import { useBetaOptInAvailable } from "@lumoralingo/shared/client-policy";
import { useGlobalState } from "../context/GlobalContext";

export function useBetaFeaturesEnabled(): boolean {
  const { settings } = useGlobalState().state;
  const betaOptInAvailable = useBetaOptInAvailable();
  return betaOptInAvailable && settings.betaFeaturesEnabled === true;
}

export function useFeatureEnabled(feature: FeatureId): boolean {
  return isFeatureEnabled(feature, useBetaFeaturesEnabled());
}
