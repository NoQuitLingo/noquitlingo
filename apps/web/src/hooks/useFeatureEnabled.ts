import {
  isFeatureEnabled,
  type FeatureId,
} from "@lumoralingo/shared/feature-release";
import { useGlobalState } from "../context/GlobalContext";

export function useBetaFeaturesEnabled(): boolean {
  return useGlobalState().state.settings.betaFeaturesEnabled === true;
}

export function useFeatureEnabled(feature: FeatureId): boolean {
  return isFeatureEnabled(feature, useBetaFeaturesEnabled());
}
