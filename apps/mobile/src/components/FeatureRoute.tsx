import type { ReactNode } from "react";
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

export function FeatureRoute({
  feature,
  children,
  workflowKey,
}: {
  feature: FeatureId;
  workflowKey?: string;
  children: ReactNode;
}) {
  const enabled = useFeatureEnabled(feature, workflowKey);
  const ready = useBetaFeatureReleaseReady();
  if (featureReleaseStatus[feature] === "beta" && !ready) return null;
  return enabled ? (
    children
  ) : (
    <Redirect href={mobileRoutes.tabLibrary() as never} />
  );
}
