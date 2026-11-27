import type { ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";
import { Redirect } from "expo-router";
import {
  featureReleaseStatus,
  type FeatureId,
} from "@lumoralingo/shared/feature-release";
import {
  useBetaFeatureReleaseReady,
  useFeatureEnabled,
} from "../hooks/useFeatureEnabled";
import { mobileRoutes } from "../navigation/routes";
import { useMobileTheme } from "../theme/mobileThemeContext";

export function FeatureRoute({
  feature,
  children,
}: {
  feature: FeatureId;
  children: ReactNode;
}) {
  const { surfaces } = useMobileTheme();
  const enabled = useFeatureEnabled(feature);
  const ready = useBetaFeatureReleaseReady();
  if (featureReleaseStatus[feature] === "beta" && !ready) {
    return (
      <View
        className="flex-1 items-center justify-center bg-surface-canvas"
        style={surfaces.page}
      >
        <ActivityIndicator />
      </View>
    );
  }
  return enabled ? (
    children
  ) : (
    <Redirect href={mobileRoutes.tabLibrary() as never} />
  );
}
